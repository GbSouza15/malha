import { Clock, FolderGit2, Play, Plus, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { RunEvent } from "@malha/engine/types";
import type { GateDecision } from "@malha/engine/types";
import type { Project, ScheduledTask, ScheduleStep, ScheduleWhen } from "../../../shared/api";
import { nextDue, SCHEDULE_APPROVAL_DAYS, SCHEDULE_MAX_MINUTES, SCHEDULE_MAX_STEPS } from "../../../shared/schedule";
import { bridge } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { intlLocale, t } from "../lib/i18n";
import { scheduledGraph, squadOf, type Squad } from "../lib/squad";
import { useAgents } from "../state/agents";
import { useProjects } from "../state/projects";
import { useRun } from "../state/run";
import { initScheduledListeners, useScheduled } from "../state/scheduled";
import { useUi } from "../state/ui";
import { Segmented, SelectValue } from "./controls";
import { Markdown } from "./Markdown";

// Tarefas agendadas: rodam sozinhas numa cópia do projeto, no horário, quando abre um PR ou quando a main muda.
// As etapas trabalham no Automático; a aprovação (se houver) espera você aqui e em "Precisa de você".

type Draft = { id: string; name: string; projectId: string; enabled: boolean; when: ScheduleWhen; steps: ScheduleStep[]; approval: string };

const WEEKDAYS = () => [t("domingo"), t("segunda"), t("terça"), t("quarta"), t("quinta"), t("sexta"), t("sábado")];

function whenText(w: ScheduleWhen): string {
  if (w.kind === "pr") return t("quando abrirem um PR");
  if (w.kind === "main") return t("quando a main mudar");
  const day = w.repeat === "weekdays" ? t("dias úteis") : w.repeat === "weekly" ? t("toda {day}", { day: WEEKDAYS()[w.weekday ?? 1]! }) : t("todo dia");
  return t("{day} às {time}", { day, time: w.time });
}

const fresh = (projectId: string, squad: Squad | null): Draft => ({
  id: crypto.randomUUID(),
  name: "",
  projectId,
  enabled: true,
  when: { kind: "time", repeat: "weekdays", time: "02:00" },
  steps: [{ member: squad?.lead.key ?? "dev", text: "" }],
  approval: "",
});

const draftOf = (x: ScheduledTask): Draft => ({ id: x.id, name: x.name, projectId: x.projectId, enabled: x.enabled, when: x.when, steps: x.steps, approval: x.approval });

function Card({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="secv-card">
      <div className="secv-card-head">
        <span className="secv-card-title">
          <strong>{title}</strong>
          {hint && <span className="muted">{hint}</span>}
        </span>
      </div>
      {children}
    </section>
  );
}

export function ScheduledView() {
  const list = useScheduled((s) => s.list);
  const loaded = useScheduled((s) => s.loaded);
  const projects = useProjects((s) => s.list);
  const agents = useAgents((s) => s.agents);
  const gates = useRun((s) => s.gates);
  const [selId, setSelId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const notify = useUi((s) => s.notify);

  useEffect(() => {
    initScheduledListeners();
    void useScheduled.getState().load();
  }, []);

  const saved = list.find((x) => x.id === selId) ?? null;
  // Abre a primeira (ou uma nova, se não houver nenhuma) ao chegar.
  useEffect(() => {
    if (draft || !loaded) return;
    if (saved) setDraft(draftOf(saved));
    else if (list[0]) {
      setSelId(list[0].id);
      setDraft(draftOf(list[0]));
    } else if (projects[0]) setDraft(fresh(projects[0].id, squadOf(projects[0], agents)));
  }, [list, projects, loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  const project = projects.find((p) => p.id === draft?.projectId) ?? null;
  const squad = useMemo(() => (project ? squadOf(project, agents) : null), [project, agents]);
  const waiting = (x: ScheduledTask) => !!x.lastRun && (x.lastRun.status === "waiting" || gates.some((g) => g.runId === x.lastRun!.runId));
  const needYou = list.filter(waiting);

  const open = (x: ScheduledTask) => {
    setSelId(x.id);
    setDraft(draftOf(x));
    setError(null);
  };
  const create = () => {
    const p = project ?? projects[0];
    if (!p) return;
    setSelId(null);
    setDraft(fresh(p.id, squadOf(p, agents)));
    setError(null);
  };

  const save = async (d = draft) => {
    if (!d || !project || !squad) return;
    setSaving(true);
    setError(null);
    try {
      const steps = d.steps.filter((s) => s.text.trim());
      const task = await useScheduled.getState().save({ ...d, steps, graph: steps.length ? scheduledGraph(project, squad, { id: d.id, name: d.name.trim() || t("Tarefa agendada"), steps, approval: d.approval }) : null });
      setSelId(task.id);
      setDraft(draftOf(task));
      notify({ kind: "info", text: t("Tarefa salva.") });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };
  const runNow = async () => {
    if (!saved) return;
    try {
      await useScheduled.getState().runNow(saved.id);
      notify({ kind: "info", text: t("Rodando numa cópia do projeto.") });
    } catch (err) {
      setError(errorText(err));
    }
  };
  const remove = async () => {
    if (!saved || !window.confirm(t("Apagar a tarefa \"{name}\"?", { name: saved.name }))) return;
    await useScheduled.getState().remove(saved.id);
    setSelId(null);
    setDraft(null);
  };

  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const setStep = (i: number, patch: Partial<ScheduleStep>) => set({ steps: draft!.steps.map((s, k) => (k === i ? { ...s, ...patch } : s)) });

  const item = (x: ScheduledTask) => (
    <button key={x.id} className={`agent-item${selId === x.id ? " on" : ""}`} onClick={() => open(x)}>
      <span className="secv-glyph" aria-hidden>
        <Clock size={14} />
      </span>
      <span className="agent-item-text">
        <strong>{x.name}</strong>
        <span className="muted">{x.enabled ? whenText(x.when) : t("desligada")}</span>
      </span>
      {waiting(x) && <span className="secv-dot warn" aria-label={t("esperando você")} />}
    </button>
  );

  return (
    <main className="agents secv" aria-label={t("Agendadas")}>
      <aside className="agents-list">
        <button className="agent-item" onClick={create} disabled={!projects.length}>
          <span className="secv-glyph" aria-hidden>
            <Plus size={14} />
          </span>
          <span className="agent-item-text">
            <strong>{t("Nova tarefa agendada")}</strong>
            <span className="muted">{t("etapas com o seu time, numa cópia")}</span>
          </span>
        </button>
        {needYou.length > 0 && <span className="team-label secv-group">{t("Precisa de você")}</span>}
        {needYou.map(item)}
        {projects
          .filter((p) => list.some((x) => x.projectId === p.id && !waiting(x)))
          .map((p) => (
            <div key={p.id} className="sch-group">
              <span className="team-label secv-group">
                <FolderGit2 size={12} aria-hidden /> {p.name}
              </span>
              {list.filter((x) => x.projectId === p.id && !waiting(x)).map(item)}
            </div>
          ))}
        <span className="spacer" />
        <p className="muted secv-foot">{t("Rodam com o Malha aberto ou na bandeja. Se o computador estava desligado na hora, rodam uma vez quando o Malha abrir.")}</p>
      </aside>
      <section className="agents-main">
        {!projects.length ? (
          <div className="secv-scroll">
            <div className="secv-page">
              <p className="muted">{t("Adicione um projeto primeiro: as tarefas rodam numa cópia dele.")}</p>
            </div>
          </div>
        ) : !draft || !squad || !project ? null : (
          <div className="secv-scroll">
            <div className="secv-page">
              <header className="secv-head">
                <div className="secv-title">
                  <input className="sch-name" value={draft.name} placeholder={t("Nome da tarefa (ex.: Dependências da semana)")} aria-label={t("Nome da tarefa")} maxLength={80} onChange={(e) => set({ name: e.target.value })} />
                  <span className="muted">
                    {whenText(draft.when)}
                    {draft.when.kind === "time" && nextDue(draft.when) && ` · ${t("próxima: {at}", { at: nextDue(draft.when)!.toLocaleString(intlLocale(), { weekday: "short", hour: "2-digit", minute: "2-digit" }) })}`}
                  </span>
                </div>
                <span className="spacer" />
                <label className="sch-on">
                  <input type="checkbox" checked={draft.enabled} onChange={(e) => (saved ? void save({ ...draft, enabled: e.target.checked }) : set({ enabled: e.target.checked }))} />
                  {t("Ligada")}
                </label>
                <button disabled={!saved || saving} onClick={() => void runNow()}>
                  <Play size={13} aria-hidden /> {t("Rodar agora")}
                </button>
              </header>
              {error && <p className="field-error">{error}</p>}

              <Card title={t("Quando")}>
                <Segmented<ScheduleWhen["kind"]>
                  label={t("Quando")}
                  value={draft.when.kind}
                  options={[
                    ["time", t("Horário")],
                    ["pr", t("Quando abrir um PR")],
                    ["main", t("Quando a main mudar")],
                  ]}
                  onChange={(kind) => set({ when: kind === "time" ? { kind, repeat: "weekdays", time: "02:00" } : { kind } })}
                />
                {draft.when.kind === "time" && (
                  <div className="sch-row">
                    <label className="field">
                      <span className="secv-label">{t("Repetir")}</span>
                      <select value={draft.when.repeat} onChange={(e) => set({ when: { ...(draft.when as Extract<ScheduleWhen, { kind: "time" }>), repeat: e.target.value as "daily" } })}>
                        <SelectValue />
                        <option value="daily">{t("Todo dia")}</option>
                        <option value="weekdays">{t("Dias úteis")}</option>
                        <option value="weekly">{t("Uma vez por semana")}</option>
                      </select>
                    </label>
                    {draft.when.repeat === "weekly" && (
                      <label className="field">
                        <span className="secv-label">{t("Dia")}</span>
                        <select value={draft.when.weekday ?? 1} onChange={(e) => set({ when: { ...(draft.when as Extract<ScheduleWhen, { kind: "time" }>), weekday: Number(e.target.value) } })}>
                          <SelectValue />
                          {WEEKDAYS().map((d, i) => (
                            <option key={i} value={i}>
                              {d}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <label className="field">
                      <span className="secv-label">{t("Hora")}</span>
                      <input type="time" value={draft.when.time} onChange={(e) => set({ when: { ...(draft.when as Extract<ScheduleWhen, { kind: "time" }>), time: e.target.value } })} />
                    </label>
                  </div>
                )}
                {draft.when.kind === "pr" && <p className="team-hint">{t("Olha os PRs abertos do projeto no GitHub a cada 5 minutos (precisa do gh conectado). Roda uma vez por PR novo.")}</p>}
                {draft.when.kind === "main" && <p className="team-hint">{t("Roda quando a branch main (ou master) do projeto ganha um commit novo neste computador.")}</p>}
                <label className="field">
                  <span className="secv-label">{t("Projeto")}</span>
                  <select value={draft.projectId} disabled={!!saved} onChange={(e) => {
                    const p = projects.find((x) => x.id === e.target.value);
                    if (p) set({ projectId: p.id, steps: draft.steps.map((s) => ({ ...s, member: squadOf(p, agents).members.some((m) => m.key === s.member) ? s.member : squadOf(p, agents).lead.key })) });
                  }}>
                    <SelectValue />
                    {projects.map((p: Project) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              </Card>

              <Card title={t("Etapas")} hint={t("Em ordem. Cada uma recebe o que a anterior entregou.")}>
                <ol className="sch-steps">
                  {draft.steps.map((s, i) => (
                    <li key={i}>
                      <span className="fb-n">{i + 1}</span>
                      <select value={s.member} aria-label={t("Quem faz a etapa {n}", { n: i + 1 })} onChange={(e) => setStep(i, { member: e.target.value })}>
                        <SelectValue />
                        {squad.members.map((m) => (
                          <option key={m.key} value={m.key}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                      <input value={s.text} placeholder={i === 0 ? t("O que fazer (ex.: atualize as dependências com correção de segurança e rode os testes)") : t("O que fazer")} aria-label={t("O que fazer na etapa {n}", { n: i + 1 })} maxLength={1500} onChange={(e) => setStep(i, { text: e.target.value })} />
                      <button className="icon-btn" disabled={draft.steps.length === 1} onClick={() => set({ steps: draft.steps.filter((_, k) => k !== i) })} aria-label={t("Tirar a etapa {n}", { n: i + 1 })}>
                        <X size={14} aria-hidden />
                      </button>
                    </li>
                  ))}
                  <li className="sch-approval">
                    <span className="fb-n">{draft.steps.length + 1}</span>
                    <span className="sch-approval-label">{t("Aprovação:")}</span>
                    <input value={draft.approval} placeholder={t("O que você aprova antes (ex.: abrir o PR). Vazio = sem aprovação.")} aria-label={t("O que você aprova antes")} maxLength={300} onChange={(e) => set({ approval: e.target.value })} />
                  </li>
                </ol>
                <div className="row">
                  <button className="quiet" disabled={draft.steps.length >= SCHEDULE_MAX_STEPS} onClick={() => set({ steps: [...draft.steps, { member: squad.lead.key, text: "" }] })}>
                    <Plus size={13} aria-hidden /> {t("Adicionar etapa")}
                  </button>
                </div>
                {draft.approval.trim() && <p className="team-hint">{t("A aprovação aparece em Precisa de você. Depois de aprovar, quem fez a etapa 1 faz o que você aprovou. Sem resposta em {n} dias, a execução é descartada.", { n: SCHEDULE_APPROVAL_DAYS })}</p>}
              </Card>

              {saved?.lastRun && <LastRun task={saved} />}

              <Card title={t("Limites")}>
                <ul className="team-work-list">
                  <li>{t("Roda numa cópia do projeto (uma branch nova), nunca na sua pasta.")}</li>
                  <li>{t("Quem edita trabalha no Automático. Push, PR e ataques do ZAP sempre esperam você.")}</li>
                  <li>{t("No máximo {n} minutos trabalhando por execução (a espera pela aprovação não conta).", { n: SCHEDULE_MAX_MINUTES })}</li>
                </ul>
              </Card>

              <div className="row sch-actions">
                {saved && (
                  <button className="danger" onClick={() => void remove()}>
                    <Trash2 size={13} aria-hidden /> {t("Apagar")}
                  </button>
                )}
                <span className="spacer" />
                <button className="primary" disabled={saving || !draft.name.trim() || !draft.steps.some((s) => s.text.trim())} onClick={() => void save()}>
                  {saving ? t("Salvando…") : t("Salvar")}
                </button>
              </div>
            </div>
          </div>
        )}
      </section>
    </main>
  );
}

const textOf = (out: unknown): string | null => {
  if (typeof out === "string") return out.trim() || null;
  const t = out && typeof out === "object" ? (out as { text?: unknown }).text : null;
  return typeof t === "string" && t.trim() ? t.trim() : null;
};

/** A última execução: em que etapa está, o que entregou e, se espera você, a aprovação. */
function LastRun({ task }: { task: ScheduledTask }) {
  const run = task.lastRun!;
  const liveGate = useRun((s) => s.gates.find((g) => g.runId === run.runId));
  // O app principal também diz que está esperando (vale mesmo se a tela foi recarregada e perdeu o pedido).
  const gate = liveGate ?? (run.status === "waiting" ? { runId: run.runId, nodeId: "aprovacao", prompt: task.approval } : undefined);
  const [busy, setBusy] = useState(false);
  const respond = async (decision: GateDecision) => {
    if (!gate || busy) return;
    setBusy(true);
    try {
      if (liveGate) await useRun.getState().respondGate(decision, liveGate);
      else await bridge.run.respondGate(gate.runId, gate.nodeId, decision);
    } finally {
      setBusy(false);
    }
  };
  const [events, setEvents] = useState<RunEvent[] | null>(null);
  const [showDiff, setShowDiff] = useState(false);
  useEffect(() => {
    let alive = true;
    if (!run.runId) return;
    void bridge.history
      .events(run.runId)
      .then((e) => alive && setEvents(e))
      .catch(() => alive && setEvents([]));
    return () => {
      alive = false;
    };
  }, [run.runId, run.status, !!gate]); // eslint-disable-line react-hooks/exhaustive-deps
  // Só as etapas de trabalho (a aprovação tem o próprio quadro, e o fim não diz nada).
  const steps = (events ?? []).filter(
    (e): e is Extract<RunEvent, { type: "node.finished" | "node.failed" }> => (e.type === "node.finished" || e.type === "node.failed") && (e.nodeId.startsWith("etapa-") || e.nodeId === "depois"),
  );
  const decided = (events ?? []).find((e): e is Extract<RunEvent, { type: "gate.decided" }> => e.type === "gate.decided");
  const changes = steps.flatMap((e) => (e.type === "node.finished" && e.changes ? [e.changes] : []));
  const patch = changes.map((c) => c.patch).join("\n");
  const files = [...new Set(changes.flatMap((c) => c.files.map((f) => f.path)))];
  const when = new Date(run.at).toLocaleString(intlLocale(), { weekday: "short", hour: "2-digit", minute: "2-digit" });
  const status =
    gate ? t("esperando você") : run.status === "running" ? t("rodando…") : run.status === "completed" ? t("terminou") : run.status === "cancelled" ? t("parada") : t("falhou");
  return (
    <Card title={t("Última execução · {when}", { when })} hint={status}>
      {run.why && <p className="field-error">{run.why}</p>}
      {steps.length > 0 && (
        <ol className="sch-log">
          {steps.map((e, i) => (
            <li key={i} className={e.type === "node.failed" ? "bad" : undefined}>
              <span>{e.nodeId === "depois" ? (decided?.approved ? t("Você aprovou · depois") : t("Depois da aprovação")) : t("Etapa {n}", { n: e.nodeId.replace("etapa-", "") })}</span>
              <span className="muted">{e.type === "node.failed" ? e.error.slice(0, 200) : e.changes?.files.length ? t("mexeu em {n} arquivo(s)", { n: e.changes.files.length }) : t("pronta")}</span>
              {e.type === "node.finished" && textOf(e.output) && <Markdown className="sch-out" text={textOf(e.output)!.slice(0, 4000)} />}
            </li>
          ))}
        </ol>
      )}
      {gate && (
        <div className="sch-wait" role="alertdialog" aria-label={t("Esperando você")}>
          <strong>{t("Esperando você: {what}", { what: task.approval || gate.prompt || "" })}</strong>
          <div className="row">
            <button className="primary" disabled={busy} onClick={() => void respond({ approved: true })}>
              {t("Aprovar e seguir")}
            </button>
            <button onClick={() => setShowDiff((v) => !v)} disabled={!files.length}>
              {t("Ver o que mudou")}
            </button>
            <span className="spacer" />
            <button className="danger" disabled={busy} onClick={() => void respond({ approved: false, comment: t("Descartada.") })}>
              {t("Descartar")}
            </button>
          </div>
        </div>
      )}
      {!gate && files.length > 0 && (
        <button className="link-btn" onClick={() => setShowDiff((v) => !v)}>
          {showDiff ? t("Esconder o que mudou") : t("Ver o que mudou ({n} arquivo(s))", { n: files.length })}
        </button>
      )}
      {showDiff && (
        <div className="sch-diff">
          <ul>
            {files.map((f) => (
              <li key={f}>
                <code>{f}</code>
              </li>
            ))}
          </ul>
          <pre className="md-code">
            <code>{patch.slice(0, 60_000)}</code>
          </pre>
        </div>
      )}
    </Card>
  );
}

