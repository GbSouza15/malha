import { CircleCheck, CircleX, Eye, Hand, Square, X } from "lucide-react";
import { useEffect, useState } from "react";
import { validateGraph } from "../lib/flow";
import type { ActiveRunInfo } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { confirmDiscard, openRecentDocument } from "../lib/commands";
import { intlLocale, t } from "../lib/i18n";
import { useActivities, type FinishedActivity } from "../state/activities";
import { useAgents } from "../state/agents";
import { useEditor } from "../state/editor";
import { useRun } from "../state/run";
import { useUi } from "../state/ui";

// Atividades: tudo o que está rodando agora (várias execuções ao mesmo tempo) e o que terminou há pouco.
// "Ver" traz a execução para a tela (canvas, painel ou conversa); as outras seguem por trás.

const AGENT_PREFIX = "agente-";
const usd = (v: number) => (v > 0 ? `US$ ${v < 0.01 ? v.toFixed(4) : v.toFixed(2)}` : "");
const folder = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

function elapsed(fromIso: string, now: number): string {
  const s = Math.max(0, Math.round((now - new Date(fromIso).getTime()) / 1000));
  if (s < 60) return t("{n} s", { n: s });
  const m = Math.floor(s / 60);
  if (m < 60) return t("{m} min {s} s", { m, s: s % 60 });
  return t("{h} h {m} min", { h: Math.floor(m / 60), m: m % 60 });
}

/** Traz a execução para a tela: abre o pipeline (ou a conversa do agente) e passa a acompanhá-la. */
export async function showActivity(a: ActiveRunInfo): Promise<void> {
  const ui = useUi.getState();
  // Conversa com um agente: abre a conversa dele (o chat passa a acompanhar o pedido em andamento)
  if (a.graphId.startsWith(AGENT_PREFIX) && a.conversationId) {
    const agentId = a.graphId.slice(AGENT_PREFIX.length);
    if (useAgents.getState().agents.some((x) => x.id === agentId)) {
      useAgents.getState().select(agentId);
      ui.setView("agents");
      await useRun.getState().focus(a.runId);
      return;
    }
  }
  if (useEditor.getState().meta.id !== a.graphId) {
    if (a.filePath) await openRecentDocument(a.filePath);
    if (useEditor.getState().meta.id !== a.graphId) {
      // Sem arquivo (ou outro arquivo): abre o pipeline como a execução o recebeu
      const graph = await bridge.run.graph(a.runId).catch(() => null);
      const res = graph ? validateGraph(graph) : null;
      if (!res?.ok) return ui.notify({ kind: "error", text: t("Não foi possível abrir o pipeline desta execução.") });
      if (!confirmDiscard()) return;
      useEditor.getState().loadGraph(res.graph, null);
    }
  }
  await useRun.getState().focus(a.runId);
  ui.setView("pipelines");
}

async function showFinished(f: FinishedActivity): Promise<void> {
  try {
    useRun.getState().openHistorical(await bridge.history.events(f.runId));
    useUi.getState().setReport(true);
  } catch (err) {
    useUi.getState().notify({ kind: "error", text: t("Não foi possível abrir a run: {error}", { error: err instanceof Error ? err.message : String(err) }) });
  }
}

function ActiveRow({ a, now }: { a: ActiveRunInfo; now: number }) {
  const p = useActivities((s) => s.progress[a.runId]);
  const shown = useRun((s) => s.runId === a.runId && s.status === "running");
  const waiting = useRun((s) => s.gates.filter((g) => g.runId === a.runId).length + s.permissions.filter((x) => x.runId === a.runId).length);
  const working = (p?.working ?? []).map((id) => a.labels[id] ?? id);
  const stop = () => {
    if (window.confirm(t("Parar “{name}”?", { name: a.name }))) void useRun.getState().cancel(a.runId);
  };
  return (
    <li className={`act-row${waiting ? " is-waiting" : ""}`}>
      <div className="act-head">
        <span className="act-state" aria-hidden>
          {waiting ? <Hand size={14} /> : <span className="live-dot" />}
        </span>
        <strong className="act-name" title={a.name}>
          {a.name}
        </strong>
        {shown && <span className="chip">{t("na tela")}</span>}
        {waiting > 0 && <span className="chip chip-warn">{waiting === 1 ? t("esperando você") : t("{n} pedidos esperando você", { n: waiting })}</span>}
        <span className="spacer" />
        <span className="muted act-time">{elapsed(a.startedAt, now)}</span>
      </div>
      <p className="act-task" title={a.task}>
        {a.task}
      </p>
      <p className="act-meta muted">
        {working.length ? t("Trabalhando: {steps}", { steps: working.join(", ") }) : t("Preparando…")}
        {p?.done ? ` · ${p.done === 1 ? t("1 etapa pronta") : t("{n} etapas prontas", { n: p.done })}` : ""}
        {p?.costUsd ? ` · ${usd(p.costUsd)}` : ""} · <span title={a.cwd}>{folder(a.cwd)}</span>
      </p>
      {p?.line && <p className="act-line">{p.line}</p>}
      <div className="act-actions">
        <button onClick={() => void showActivity(a).then(() => useActivities.getState().setOpen(false))} disabled={shown}>
          <Eye size={14} aria-hidden /> {waiting ? t("Responder") : t("Ver")}
        </button>
        <button className="danger" onClick={stop}>
          <Square size={12} fill="currentColor" aria-hidden /> {t("Parar")}
        </button>
      </div>
    </li>
  );
}

const FINISHED_LABEL: Record<string, string> = { completed: t("concluída"), failed: t("falhou"), cancelled: t("cancelada") };

function FinishedRow({ f }: { f: FinishedActivity }) {
  const ok = f.status === "completed";
  const when = new Date(f.finishedAt).toLocaleTimeString(intlLocale(), { hour: "2-digit", minute: "2-digit" });
  return (
    <li className="act-row act-done">
      <div className="act-head">
        <span className={`act-state ${ok ? "is-ok" : "is-bad"}`} aria-hidden>
          {ok ? <CircleCheck size={14} /> : <CircleX size={14} />}
        </span>
        <strong className="act-name" title={f.name}>
          {f.name}
        </strong>
        <span className={`chip chip-${f.status}`}>{FINISHED_LABEL[f.status] ?? f.status}</span>
        <span className="spacer" />
        <span className="muted act-time">{when}</span>
        <button className="icon-btn" onClick={() => useActivities.getState().dismiss(f.runId)} title={t("Tirar da lista")} aria-label={t("Tirar da lista")}>
          <X size={13} aria-hidden />
        </button>
      </div>
      <p className="act-task" title={f.task}>
        {f.task}
      </p>
      <div className="act-actions">
        <button
          onClick={() => {
            useActivities.getState().setOpen(false);
            void showFinished(f);
          }}
        >
          {t("Ver o relatório")}
        </button>
        {f.costUsd > 0 && <span className="muted">{usd(f.costUsd)}</span>}
      </div>
    </li>
  );
}

export function ActivitiesPanel() {
  const open = useActivities((s) => s.open);
  const list = useActivities((s) => s.list);
  const finished = useActivities((s) => s.finished);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!open) return;
    void useActivities.getState().load();
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && useActivities.getState().setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearInterval(tick);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!open) return null;
  return (
    <>
      <div className="act-backdrop" onMouseDown={() => useActivities.getState().setOpen(false)} />
      <section className="act-panel" role="dialog" aria-label={t("Atividades")}>
        <header className="act-panel-head">
          <div>
            <h2>{t("Atividades")}</h2>
            <p className="muted">
              {list.length === 0
                ? t("Nada rodando agora.")
                : list.length === 1
                  ? t("1 execução em andamento")
                  : t("{n} execuções em andamento", { n: list.length })}
            </p>
          </div>
          <button className="icon-btn" onClick={() => useActivities.getState().setOpen(false)} aria-label={t("Fechar")}>
            <X size={15} aria-hidden />
          </button>
        </header>
        {list.length > 0 && (
          <ul className="act-list">
            {list.map((a) => (
              <ActiveRow key={a.runId} a={a} now={now} />
            ))}
          </ul>
        )}
        {list.length === 0 && (
          <p className="act-empty muted">{t("Rode vários pipelines e agentes ao mesmo tempo: cada um numa pasta, ou isolado em um worktree git. Tudo o que estiver em andamento aparece aqui.")}</p>
        )}
        {finished.length > 0 && (
          <>
            <span className="section-label">{t("Terminaram há pouco")}</span>
            <ul className="act-list">
              {finished.map((f) => (
                <FinishedRow key={f.runId} f={f} />
              ))}
            </ul>
          </>
        )}
      </section>
    </>
  );
}

/** O item da barra lateral, com quantas rodam e um aviso quando alguma espera você. */
export function useActivitiesBadge(): { running: number; waiting: number } {
  const running = useActivities((s) => s.list.length);
  const waiting = useRun((s) => s.gates.length + s.permissions.length);
  return { running, waiting };
}
