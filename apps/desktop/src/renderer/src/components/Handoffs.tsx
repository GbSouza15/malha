import { ArrowRight, CornerDownLeft } from "lucide-react";
import { useMemo } from "react";
import type { RunEvent } from "@malha/engine/types";
import type { Project, ProjectWork } from "../../../shared/api";
import { t } from "../lib/i18n";
import { eventList } from "../lib/runview";
import { handoffEdges, workOf, type Squad, type SquadMember } from "../lib/squad";
import { useProjects } from "../state/projects";
import { useRun } from "../state/run";
import { useUi } from "../state/ui";
import { AgentAvatar } from "./AgentAvatar";
import { Toggle } from "./controls";

// Passagens: quem foi chamado pode passar parte do trabalho para outro do time, até um limite por pedido.
// Aqui a regra (no Projeto) e a aba Time da sessão (quem está fazendo o quê e as passagens do pedido).

const helpersOf = (squad: Squad) => squad.members.filter((m) => m.key !== squad.lead.key);

/** Projeto › Passagens: quem pode passar para quem. */
export function HandoffsCard({ project, squad, busy, solo }: { project: Project; squad: Squad; busy: boolean; solo?: boolean }) {
  const helpers = helpersOf(squad);
  const work = workOf(project);
  const on = !!project.work?.handoffs;
  const save = (handoffs: ProjectWork["handoffs"] | undefined) => {
    const { handoffs: _old, ...rest } = project.work ?? {};
    void useProjects.getState().setWork(project.id, handoffs ? { ...rest, handoffs } : rest);
  };
  const callers = helpers.filter((m) => !m.codex);
  const turnOn = (v: boolean) => {
    if (!v) return save(undefined);
    // Começa com todos podendo passar para todos; dá para tirar quem não deve.
    save({ pass: Object.fromEntries(callers.map((m) => [m.key, helpers.filter((x) => x !== m).map((x) => x.key)])), max: work.maxHandoffs });
  };
  const toggle = (from: SquadMember, to: SquadMember) => {
    const cur = new Set(work.pass[from.key] ?? []);
    if (cur.has(to.key)) cur.delete(to.key);
    else cur.add(to.key);
    const pass = { ...work.pass, [from.key]: [...cur] };
    if (!Object.values(pass).some((v) => v.length)) return save(undefined);
    save({ pass, max: work.maxHandoffs });
  };
  const setMax = (raw: string) => {
    const n = Math.round(Number(raw));
    if (!Number.isFinite(n) || n < 1 || n > 20) return;
    save({ pass: work.pass, max: n });
  };
  return (
    <div className="secv-card team-work-card">
      <strong>{t("Passagens entre agentes")}</strong>
      <span className="field-hint">{t("Quem o {name} chamou pode passar parte do trabalho para outro do time, sem voltar a ele a cada passo.", { name: squad.lead.name })}</span>
      {solo ? (
        <p className="team-hint">{t("Com o Codex como fonte de IA, ele faz sozinho e não chama o time: as passagens valem quando a fonte é o Claude.")}</p>
      ) : helpers.length < 2 ? (
        <p className="team-hint">{t("Precisa de pelo menos dois agentes além do {name}.", { name: squad.lead.name })}</p>
      ) : (
        <>
          <Toggle label={t("Deixar o time passar trabalho entre si")} hint={t("Desligado, só o {name} chama os outros.", { name: squad.lead.name })} checked={on} disabled={busy} onChange={turnOn} />
          {on && (
            <>
              <div className="ho-rules" role="group" aria-label={t("Quem pode passar para quem")}>
                {callers.map((from) => (
                  <div key={from.key} className="ho-rule">
                    <span className="ho-from">
                      <AgentAvatar icon={from.icon} name={from.name} size={18} />
                      {from.name}
                    </span>
                    <ArrowRight size={13} aria-hidden className="muted" />
                    <span className="ho-to">
                      {helpers
                        .filter((x) => x !== from)
                        .map((to) => (
                          <label key={to.key}>
                            <input type="checkbox" checked={(work.pass[from.key] ?? []).includes(to.key)} disabled={busy} onChange={() => toggle(from, to)} />
                            {to.name}
                          </label>
                        ))}
                    </span>
                  </div>
                ))}
              </div>
              <label className="ho-max">
                <span>{t("Passagens por pedido")}</span>
                <input type="number" min={1} max={20} defaultValue={work.maxHandoffs} disabled={busy} onBlur={(e) => setMax(e.target.value)} aria-label={t("Passagens por pedido")} />
              </label>
              <p className="team-hint">{t("Depois disso, quem está com o trabalho devolve para o {name}. Ninguém passa de volta para quem já está esperando na fila.", { name: squad.lead.name })}</p>
            </>
          )}
        </>
      )}
    </div>
  );
}

type Who = { state: "working" | "waiting" | "done" | "idle"; on?: string };

/** O que cada um está fazendo no pedido (pelos eventos dele). */
function statesOf(events: readonly RunEvent[], members: readonly SquadMember[], running: Record<string, string>): Record<string, Who> {
  const out: Record<string, Who> = {};
  const open = new Map<string, string>(); // callId → quem chamou
  const waitingOn = new Map<string, string>(); // quem chamou → quem foi chamado
  const finished = new Set<string>();
  for (const e of events) {
    if (e.type === "call.started") {
      open.set(e.callId, e.from);
      waitingOn.set(e.from, e.to);
    } else if (e.type === "call.finished") {
      open.delete(e.callId);
      waitingOn.delete(e.from);
    } else if (e.type === "node.finished") finished.add(e.nodeId);
  }
  for (const m of members) {
    const on = waitingOn.get(m.nodeId);
    if (running[m.nodeId] === "running" && on) out[m.nodeId] = { state: "waiting", on };
    else if (running[m.nodeId] === "running") out[m.nodeId] = { state: "working" };
    else if (finished.has(m.nodeId)) out[m.nodeId] = { state: "done" };
    else out[m.nodeId] = { state: "idle" };
  }
  return out;
}

/** A aba Time da sessão: quem está fazendo o quê, as passagens deste pedido e a regra. */
export function TeamPanel({ project, squad, solo }: { project: Project; squad: Squad; solo?: boolean }) {
  const log = useRun((s) => s.events);
  const status = useRun((s) => s.nodeStatus);
  const events = useMemo(() => eventList(log), [log]);
  const name = (id: string) => squad.members.find((m) => m.nodeId === id)?.name ?? id;
  const who = statesOf(events, squad.members, status as Record<string, string>);
  const calls = events.filter((e): e is Extract<RunEvent, { type: "call.started" }> => e.type === "call.started");
  const results = new Map(events.filter((e): e is Extract<RunEvent, { type: "call.finished" }> => e.type === "call.finished").map((e) => [e.callId, e.ok]));
  // Passagem: chamada feita de dentro de outra chamada (quem chamou já tinha sido chamado).
  const handoffs = calls.filter((c) => !!c.branch && c.branch.startsWith("call:"));
  const work = workOf(project);
  const rules = handoffEdges(helpersOf(squad), work.pass);
  const on = !!project.work?.handoffs && rules.length > 0;
  const label = (w: Who) =>
    w.state === "waiting" ? t("esperando {name}", { name: name(w.on!) }) : w.state === "working" ? t("trabalhando…") : w.state === "done" ? t("entregou") : t("livre");
  return (
    <div className="ho-panel">
      <section className="secv-card" aria-label={t("Quem está no time")}>
        <strong>{t("Time desta sessão")}</strong>
        <ul className="ho-members">
          {squad.members.map((m) => {
            const w = who[m.nodeId]!;
            return (
              <li key={m.key}>
                <AgentAvatar icon={m.icon} name={m.name} size={22} />
                <span className="ho-member-name">
                  <span>
                    {m.name}
                    {m.key === squad.lead.key && <span className="muted small"> · {t("conversa com você")}</span>}
                  </span>
                  <span className="field-hint">{m.about}</span>
                </span>
                <span className={`ho-state ${w.state}`}>
                  {(w.state === "working" || w.state === "waiting") && <span className="live-dot" aria-hidden />}
                  {label(w)}
                </span>
              </li>
            );
          })}
        </ul>
      </section>
      <section className="secv-card" aria-label={t("Passagens deste pedido")}>
        <strong>{t("Chamadas e passagens deste pedido")}</strong>
        {on && <span className="field-hint">{t("{n} de {max} passagens antes de voltar ao {name}", { n: handoffs.length, max: work.maxHandoffs, name: squad.lead.name })}</span>}
        {calls.length === 0 ? (
          <p className="team-hint">{t("Ninguém chamou ninguém neste pedido ainda.")}</p>
        ) : (
          <ol className="ho-calls">
            {calls.map((c) => {
              const ok = results.get(c.callId);
              const pass = handoffs.includes(c);
              return (
                <li key={c.callId}>
                  <span className="ho-call-who">
                    {name(c.from)} <ArrowRight size={12} aria-hidden /> {name(c.to)}
                  </span>
                  <span className="ho-call-kind muted small">{pass ? t("passagem") : t("chamada")}</span>
                  <span className="ho-call-req">{c.request.replace(/\s+/g, " ").slice(0, 160)}</span>
                  <span className="muted small">{ok === undefined ? t("em andamento") : ok ? t("voltou") : t("falhou")}</span>
                </li>
              );
            })}
          </ol>
        )}
      </section>
      <section className="secv-card" aria-label={t("Quem pode passar para quem")}>
        <strong>{t("Quem pode passar para quem")}</strong>
        {on ? (
          <ul className="ho-rule-list">
            {helpersOf(squad)
              .filter((m) => !m.codex)
              .map((m) => {
                const to = rules.filter((r) => r.from === m).map((r) => r.to.name);
                return (
                  <li key={m.key}>
                    <strong>{m.name}</strong>
                    {to.length ? (
                      <>
                        <ArrowRight size={12} aria-hidden /> {to.join(", ")}
                      </>
                    ) : (
                      <>
                        <CornerDownLeft size={12} aria-hidden /> {t("só devolve")}
                      </>
                    )}
                  </li>
                );
              })}
            <li className="muted">{t("Depois de {n} passagens, volta ao {name}.", { n: work.maxHandoffs, name: squad.lead.name })}</li>
          </ul>
        ) : solo ? (
          <p className="team-hint">{t("Com o Codex como fonte de IA, ele faz sozinho e não chama o time: as passagens valem quando a fonte é o Claude.")}</p>
        ) : (
          <p className="team-hint">{t("Só o {name} chama os outros. Para deixar o time passar trabalho entre si, ligue as passagens no Projeto.", { name: squad.lead.name })}</p>
        )}
        <button className="link-btn" onClick={() => useUi.getState().setProjectOpen(true)}>
          {t("Mudar no Projeto")}
        </button>
      </section>
    </div>
  );
}

