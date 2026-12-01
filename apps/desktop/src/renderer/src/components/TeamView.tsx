import { CircleAlert, FileText, FolderOpen, MessagesSquare, Plus, Send, Square, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { RunEvent } from "@malha/engine/types";
import type { ChatMessage, Project } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { validateGraph } from "../lib/flow";
import { groupMessages, type GroupMessage } from "../lib/groupChat";
import { t } from "../lib/i18n";
import { loadPref, savePref } from "../lib/prefs";
import { eventList } from "../lib/runview";
import { findSquad, readRules, SQUADS, squadGraph, squadGraphId, squadMembers, squadOf, writeRules, type SquadKind, type SquadMember } from "../lib/squad";
import { tokensText } from "../lib/tokens";
import { errorText } from "../lib/errors";
import { useActivities } from "../state/activities";
import { useAgents } from "../state/agents";
import { useChat } from "../state/chat";
import { useProjects } from "../state/projects";
import { useRun } from "../state/run";
import { useUi } from "../state/ui";
import { Asks, ChatLabels, openReport } from "./ChatPanel";
import { AgentAvatar } from "./cosmos/AgentAvatar";
import { Markdown } from "./Markdown";

// Conversa: a tela principal do Malha. Um projeto por aba; em cada um, você pede como pediria ao Claude e o time
// (Organizador → Dev ⇄ Revisor) trabalha, conversando à vista. No fim, você decide se leva para o projeto.

const usd = (n: number) => t("US$ {value}", { value: n < 0.01 && n > 0 ? n.toFixed(4) : n.toFixed(2) });

// Eventos das respostas já gravadas: buscados uma vez por resposta.
const eventCache = new Map<string, Promise<RunEvent[]>>();
function useRunEvents(runId: string | undefined): readonly RunEvent[] | null {
  const [events, setEvents] = useState<readonly RunEvent[] | null>(null);
  useEffect(() => {
    if (!runId) return;
    let alive = true;
    let p = eventCache.get(runId);
    if (!p) {
      p = bridge.history.events(runId).catch(() => []);
      eventCache.set(runId, p);
    }
    void p.then((e) => alive && setEvents(e));
    return () => {
      alive = false;
    };
  }, [runId]);
  return events;
}

// ── Abas de projeto ─────────────────────────────────────────────────────

function ProjectTabs({ projects, current }: { projects: Project[]; current: Project }) {
  const actives = useActivities((s) => s.list);
  return (
    <div className="team-tabs" role="tablist" aria-label={t("Projetos")}>
      {projects.map((p) => {
        const runs = actives.filter((r) => r.graphId === squadGraphId(p.id));
        const waiting = runs.some((r) => r.waiting > 0);
        return (
          <button key={p.id} role="tab" aria-selected={p.id === current.id} className={`team-tab${p.id === current.id ? " on" : ""}`} onClick={() => useProjects.getState().select(p.id)} title={p.repo}>
            <AgentAvatar icon={p.icon} size={18} still />
            <span>{p.name}</span>
            {waiting ? <span className="team-badge wait">{t("esperando você")}</span> : runs.length ? <span className="team-badge work">{t("trabalhando")}</span> : null}
          </button>
        );
      })}
      <button className="team-tab add" onClick={() => useUi.getState().setView("projects")} title={t("Criar ou configurar projetos")}>
        <Plus size={14} aria-hidden /> {t("projeto")}
      </button>
    </div>
  );
}

// ── O time e as regras ───────────────────────────────────────────────────

function useRules(project: Project) {
  const [md, setMd] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setMd(null);
    bridge.projects
      .instructions(project.id)
      .then((r) => alive && setMd(r.text))
      .catch(() => alive && setMd(""));
    return () => {
      alive = false;
    };
  }, [project.id, project.repo]);
  const rules = md === null ? [] : readRules(md);
  const save = async (next: string[]) => {
    const base = md ?? (await bridge.projects.instructions(project.id)).text;
    const r = await bridge.projects.setInstructions(project.id, writeRules(base, next));
    setMd(r.text);
  };
  return { rules, loaded: md !== null, add: (rule: string) => save([...rules, rule]), remove: (i: number) => save(rules.filter((_, k) => k !== i)) };
}

function TeamSide({ members, status, rules, squad, setSquad, busy }: { members: SquadMember[]; status: Record<string, string | undefined>; rules: ReturnType<typeof useRules>; squad: SquadKind; setSquad(k: SquadKind): void; busy: boolean }) {
  return (
    <aside className="team-side" aria-label={t("Time e regras")}>
      <label className="team-formation">
        <span className="team-label">{t("Formação")}</span>
        <select value={squad} onChange={(e) => setSquad(e.target.value as SquadKind)} disabled={busy} title={busy ? t("Troque quando o pedido em andamento terminar") : undefined}>
          {SQUADS.map((q) => (
            <option key={q.kind} value={q.kind}>
              {q.name}
            </option>
          ))}
        </select>
        <span className="team-hint">{squadOf(squad).about}</span>
      </label>
      <span className="team-label">{t("Seu time")}</span>
      {members.map((m) => (
        <div key={m.nodeId} className={`team-member role-${m.role}${status[m.nodeId] ? " busy" : ""}`}>
          <AgentAvatar icon={m.icon} size={28} working={!!status[m.nodeId]} />
          <span className="team-member-text">
            <strong title={m.name}>{m.name}</strong>
            <span>{status[m.nodeId] ?? t("livre")}</span>
          </span>
        </div>
      ))}
      <p className="team-hint">{t("Para usar os seus agentes, dê a eles “Organizador”, “Dev” ou “Revisor” no nome (área Agentes).")}</p>
      <span className="team-label">{t("Regras do time")}</span>
      {rules.rules.length === 0 ? (
        <p className="team-hint">{t("Nenhuma ainda. Escreva /regra na conversa para criar uma.")}</p>
      ) : (
        <ul className="team-rules">
          {rules.rules.map((r, i) => (
            <li key={`${i}-${r}`}>
              <span>{r}</span>
              <button className="icon-btn" onClick={() => void rules.remove(i).catch((err) => useUi.getState().notify({ kind: "error", text: errorText(err) }))} aria-label={t("Apagar a regra")} title={t("Apagar a regra")}>
                <X size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="team-hint">{t("Ficam no CLAUDE.md do projeto: todo agente recebe em cada pedido.")}</p>
    </aside>
  );
}

// ── A conversa de grupo ─────────────────────────────────────────────────

function AgentSays({ m, members }: { m: GroupMessage; members: SquadMember[] }) {
  const me = members.find((x) => x.nodeId === m.nodeId);
  if (m.fromYou) {
    return (
      <div className="gc-msg role-you">
        <div className="gc-body">
          <div className="gc-head">
            <strong>{t("Você")}</strong>
            <span className="gc-to">{t("recado para {who}", { who: me?.name ?? m.nodeId })}</span>
          </div>
          <div className="gc-bubble">{m.text}</div>
        </div>
      </div>
    );
  }
  const to = m.to === "you" ? t("você") : members.find((x) => x.nodeId === m.to)?.name;
  const [open, setOpen] = useState(false);
  const long = m.text.length > 900 || m.text.split("\n").length > 14;
  return (
    <div className={`gc-msg role-${me?.role ?? "dev"}`}>
      <AgentAvatar icon={me?.icon ?? "lua"} size={30} still />
      <div className="gc-body">
        <div className="gc-head">
          <strong>{me?.name ?? m.nodeId}</strong>
          {to && <span className="gc-to">{t("para {who}", { who: to })}</span>}
          {m.visit > 1 && <span className="gc-to">{t("{n}ª vez", { n: m.visit })}</span>}
        </div>
        <div className={`gc-bubble${long && !open ? " clamped" : ""}`}>
          {m.failed ? <p className="field-error">{m.failed}</p> : m.text ? <Markdown text={m.text} /> : <p className="muted">{t("(sem texto)")}</p>}
        </div>
        {long && (
          <button className="link-btn" onClick={() => setOpen((o) => !o)}>
            {open ? t("mostrar menos") : t("ver tudo")}
          </button>
        )}
        {m.review && <span className={`gc-stamp ${m.review.approved ? "ok" : "bad"}`}>{m.review.approved ? (m.review.round ? t("aprovado · depois de {n} volta(s)", { n: m.review.round }) : t("aprovado de primeira")) : t("reprovado · {n}ª volta para corrigir", { n: m.review.round })}</span>}
        {m.changedFiles > 0 && <span className="gc-meta">{m.changedFiles === 1 ? t("mexeu em 1 arquivo") : t("mexeu em {n} arquivos", { n: m.changedFiles })}</span>}
      </div>
    </div>
  );
}

function Decide({ last }: { last: ChatMessage }) {
  const current = useChat((s) => s.current);
  const busy = useChat((s) => s.busy);
  const act = useChat((s) => s.act);
  const reveal = useChat((s) => s.reveal);
  if (!current || current.state !== "active" || busy || last.status !== "completed") return null;
  if (!current.branch) {
    return (
      <div className="gc-decide">
        <span className="muted">{t("A pasta não é um repositório git: o time mexeu direto nela.")}</span>
        <div className="row">
          <button onClick={() => void reveal()}>
            <FolderOpen size={13} aria-hidden /> {t("Abrir a pasta")}
          </button>
        </div>
      </div>
    );
  }
  const confirm = (kind: "integrate" | "discard") => {
    const ok = window.confirm(
      kind === "integrate"
        ? t("Levar o que o time fez (branch \"{branch}\") para o seu projeto?\n\nA conversa termina e o worktree é removido.", { branch: current.branch! })
        : t("Jogar fora tudo o que o time fez nesta conversa (branch \"{branch}\")?", { branch: current.branch! }),
    );
    if (ok) void act(kind);
  };
  return (
    <div className="gc-decide">
      <strong>{t("Levo para o seu projeto?")}</strong>
      <span className="muted">
        {t("Tudo está na branch")} <code>{current.branch}</code>
      </span>
      <div className="row">
        <button className="primary" onClick={() => confirm("integrate")}>
          {t("Sim, integrar")}
        </button>
        <button onClick={() => useUi.getState().setView("review")}>{t("Ver o que mudou")}</button>
        <button className="danger" onClick={() => confirm("discard")}>
          {t("Descartar")}
        </button>
      </div>
    </div>
  );
}

function MalhaSays({ m, members, labels, last }: { m: ChatMessage; members: SquadMember[]; labels: Record<string, string>; last: boolean }) {
  const events = useRunEvents(m.runId ?? undefined);
  const agents = useMemo(() => new Set(members.map((x) => x.nodeId)), [members]);
  const said = useMemo(() => (events ? groupMessages(events, agents) : []), [events, agents]);
  const failed = m.status === "failed" || m.status === "cancelled";
  const why = failed ? m.text.split("Não consegui terminar:").at(-1)?.trim() : "";
  return (
    <>
      {said.map((g) => (
        <AgentSays key={g.key} m={g} members={members} />
      ))}
      <div className="gc-msg role-malha">
        <span className="gc-malha-mark" aria-hidden>
          ⊞
        </span>
        <div className="gc-body">
          <div className="gc-head">
            <strong>Malha</strong>
          </div>
          <div className="gc-bubble">
            {failed ? (
              <p>
                <CircleAlert size={13} aria-hidden /> {m.status === "cancelled" ? t("Parei a pedido seu.") : t("Não consegui terminar: {why}", { why: why || t("erro desconhecido") })}
              </p>
            ) : (
              <p>{said.length ? t("Pronto. O time terminou este pedido.") : m.text}</p>
            )}
          </div>
          <div className="gc-meta">
            {m.costUsd > 0 ? usd(m.costUsd) : t("na assinatura")}
            {m.usage && ` · ${tokensText(m.usage)}`}
            {m.runId && (
              <button className="link-btn" onClick={() => void openReport(m.runId!, labels)}>
                <FileText size={12} aria-hidden /> {t("Relatório")}
              </button>
            )}
          </div>
          {last && <Decide last={m} />}
        </div>
      </div>
    </>
  );
}

function LiveTurn({ members }: { members: SquadMember[] }) {
  const log = useRun((s) => s.events);
  const status = useRun((s) => s.nodeStatus);
  const agents = useMemo(() => new Set(members.map((x) => x.nodeId)), [members]);
  const said = useMemo(() => groupMessages(eventList(log), agents), [log, agents]);
  const working = members.filter((m) => status[m.nodeId] === "running");
  return (
    <>
      {said.map((g) => (
        <AgentSays key={g.key} m={g} members={members} />
      ))}
      <div className="gc-working" aria-live="polite">
        <span className="live-dot" aria-hidden />
        {working.length ? working.map((m) => m.name).join(", ") + " " + t("trabalhando…") : t("Começando…")}
      </div>
      <Asks />
    </>
  );
}

const EXAMPLES = [t("Explique como este projeto está organizado"), t("Faça a próxima etapa do plano"), t("Revise o que mudou desde o último commit")];

function GroupChat({ project, members, labels, rules, setSquad }: { project: Project; members: SquadMember[]; labels: Record<string, string>; rules: ReturnType<typeof useRules>; setSquad(k: SquadKind): void }) {
  const conversations = useChat((s) => s.conversations);
  const current = useChat((s) => s.current);
  const messages = useChat((s) => s.messages);
  const busy = useChat((s) => s.busy);
  const select = useChat((s) => s.select);
  const send = useChat((s) => s.send);
  const cancel = useChat((s) => s.cancel);
  const notify = useUi((s) => s.notify);
  const [text, setText] = useState("");
  const endRef = useRef<HTMLDivElement>(null);
  const liveLen = useRun((s) => s.events.size);
  const closed = current !== null && current.state !== "active";
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length, busy, liveLen]);

  const submit = async (raw = text) => {
    const v = raw.trim();
    if (!v) return;
    // Comandos do time: não vão para os agentes.
    const rule = /^\/regra\s+(.+)$/is.exec(v);
    if (rule) {
      try {
        await rules.add(rule[1]!.trim());
        setText("");
        notify({ kind: "info", text: t("Regra anotada: o time segue a partir do próximo pedido.") });
      } catch (err) {
        notify({ kind: "error", text: errorText(err) });
      }
      return;
    }
    const squadCmd = /^\/squad\b\s*(.*)$/is.exec(v);
    if (squadCmd) {
      const found = findSquad(squadCmd[1] ?? "");
      if (!found) return notify({ kind: "error", text: t("Formações: {list}. Ex.: /squad so dev", { list: SQUADS.map((q) => q.name).join(", ") }) });
      if (busy) return notify({ kind: "error", text: t("Troque a formação quando o pedido em andamento terminar.") });
      setSquad(found.kind);
      setText("");
      return notify({ kind: "info", text: t("Formação: {name}. O próximo pedido já usa ela.", { name: found.name }) });
    }
    if (/^\/para\b/i.test(v)) {
      setText("");
      if (busy) await cancel();
      return;
    }
    if (v.startsWith("/")) return notify({ kind: "error", text: t("Comando desconhecido. Use /regra texto, /squad nome ou /para.") });
    if (busy || closed) return;
    if (await send(v, loadPref("malha.model").trim() || undefined)) setText("");
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  };

  return (
    <section className="team-chat" aria-label={t("Conversa")}>
      <header className="team-chat-head">
        <MessagesSquare size={15} aria-hidden />
        {conversations.length > 0 ? (
          <select className="chat-select" value={current?.id ?? ""} onChange={(e) => void select(e.target.value || null)} disabled={busy} aria-label={t("Conversa")}>
            <option value="">{t("Nova conversa…")}</option>
            {conversations.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
                {c.state !== "active" ? ` (${c.state === "integrated" ? t("integrada") : t("descartada")})` : ""}
              </option>
            ))}
          </select>
        ) : (
          <strong>{t("Conversa com o time")}</strong>
        )}
        <span className="spacer" />
        <span className="team-where" title={t("Todo o time trabalha na pasta do projeto. Para trocar, mude a pasta em Projetos.")}>
          <FolderOpen size={13} aria-hidden /> <code>{project.repo}{current?.branch ? ` · ${current.branch}` : ""}</code>
        </span>
        {current && (
          <button className="icon-btn" disabled={busy} onClick={() => void select(null)} title={t("Começar outra conversa")} aria-label={t("Nova conversa")}>
            <Plus size={16} />
          </button>
        )}
      </header>

      <div className="team-log" role="log">
        {messages.length === 0 && !busy && (
          <div className="gc-empty">
            <strong>{t("Peça como você pediria ao Claude.")}</strong>
            <p className="muted">{t("O Organizador divide o trabalho, o Dev faz e o Revisor confere. Você acompanha a conversa deles aqui e decide no fim. Tudo acontece em {repo}.", { repo: project.repo })}</p>
            <div className="gc-examples">
              {EXAMPLES.map((ex) => (
                <button key={ex} onClick={() => setText(ex)}>
                  {ex}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m) =>
          m.role === "user" ? (
            <div key={m.seq} className="gc-msg role-you">
              <div className="gc-body">
                <div className="gc-head">
                  <strong>{t("Você")}</strong>
                </div>
                <div className="gc-bubble">{m.text}</div>
              </div>
            </div>
          ) : (
            <MalhaSays key={m.seq} m={m} members={members} labels={labels} last={m === lastAssistant} />
          ),
        )}
        {busy && <LiveTurn members={members} />}
        <div ref={endRef} />
      </div>

      {closed ? (
        <p className="note team-closed">{current?.state === "integrated" ? t("Esta conversa foi integrada. Comece outra com o +.") : t("Esta conversa foi descartada. Comece outra com o +.")}</p>
      ) : (
        <div className="team-composer">
          <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} placeholder={t("Peça o que precisa… (Enter envia) · /regra texto · /squad · /para")} aria-label={t("Mensagem")} />
          {busy ? (
            <button className="danger" onClick={() => void cancel()} title={t("Para o time")}>
              <Square size={12} fill="currentColor" aria-hidden /> {t("Parar")}
            </button>
          ) : (
            <button className="primary" disabled={!text.trim()} onClick={() => void submit()}>
              <Send size={14} aria-hidden /> {t("Enviar")}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

// ── O que cada um está fazendo ───────────────────────────────────────────

/** Os recados que ainda esperam cada agente (atualiza quando a run anda, porque é ela que entrega). */
function usePendingNotes(conversationId: string | undefined) {
  const [pending, setPending] = useState<Record<string, string[]>>({});
  const tick = useRun((s) => s.events.size);
  useEffect(() => {
    if (!conversationId) return setPending({});
    let alive = true;
    bridge.chat
      .notes(conversationId)
      .then((p) => alive && setPending(p))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [conversationId, tick]);
  return [pending, setPending] as const;
}

function NoteBox({ member, conversationId, onSent }: { member: SquadMember; conversationId: string | undefined; onSent(p: Record<string, string[]>): void }) {
  const [text, setText] = useState("");
  const send = async () => {
    const v = text.trim();
    if (!v) return;
    if (!conversationId) return useUi.getState().notify({ kind: "error", text: t("Mande o primeiro pedido na conversa antes de falar com um agente.") });
    try {
      onSent(await bridge.chat.note(conversationId, member.nodeId, v));
      setText("");
    } catch (err) {
      useUi.getState().notify({ kind: "error", text: errorText(err) });
    }
  };
  return (
    <form
      className="team-note"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder={t("Falar só com {name}…", { name: member.name })} aria-label={t("Recado para {name}", { name: member.name })} />
    </form>
  );
}

function WorkingNow({ members, live }: { members: SquadMember[]; live: boolean }) {
  const status = useRun((s) => s.nodeStatus);
  const tail = useRun((s) => s.tail);
  const conversationId = useChat((s) => s.current?.id);
  const closed = useChat((s) => !!s.current && s.current.state !== "active");
  const [pending, setPending] = usePendingNotes(conversationId);
  return (
    <aside className="team-work" aria-label={t("Trabalhando agora")}>
      <span className="team-label">{t("Trabalhando agora")}</span>
      {members.map((m) => {
        const st = live ? status[m.nodeId] : undefined;
        const lines = live ? (tail[m.nodeId] ?? []).slice(-6) : [];
        return (
          <div key={m.nodeId} className={`team-card role-${m.role}${st === "running" ? " busy" : ""}`}>
            <div className="team-card-head">
              <AgentAvatar icon={m.icon} size={20} still />
              <strong title={m.name}>{m.name}</strong>
              <span className="team-card-state">{st === "running" ? t("trabalhando") : st === "ok" ? t("entregou") : st === "failed" ? t("falhou") : t("livre")}</span>
            </div>
            <ul className="team-steps">
              {lines.length === 0 ? (
                <li className="muted">{st === "running" ? t("começando…") : t("nada agora")}</li>
              ) : (
                lines.map((l, i) => (
                  <li key={i} className={l.kind === "tool" ? "tool" : ""}>
                    {l.text}
                  </li>
                ))
              )}
            </ul>
            {(pending[m.nodeId] ?? []).map((n, i) => (
              <p key={i} className="team-pending" title={t("Chega quando ele começar ou terminar o passo atual")}>
                {t("recado na fila: {text}", { text: n })}
              </p>
            ))}
            {!closed && <NoteBox member={m} conversationId={conversationId} onSent={setPending} />}
          </div>
        );
      })}
      <p className="team-hint">{t("O recado chega quando o agente começa, ou assim que ele termina o passo em que está. Se ele já terminou, fica para o próximo pedido.")}</p>
    </aside>
  );
}

// ── A tela ───────────────────────────────────────────────────────────────

export function TeamView() {
  const projects = useProjects((s) => s.list);
  const currentId = useProjects((s) => s.currentId);
  const loaded = useProjects((s) => s.loaded);
  const agents = useAgents((s) => s.agents);
  const project = projects.find((p) => p.id === currentId) ?? projects[0] ?? null;

  useEffect(() => {
    void useProjects.getState().load();
    void useAgents.getState().load();
  }, []);
  // Sem projeto escolhido na barra lateral: a Conversa abre no primeiro.
  useEffect(() => {
    if (loaded && !currentId && projects[0]) useProjects.getState().select(projects[0].id);
  }, [loaded, currentId, projects]);

  if (!project) {
    return (
      <main className="page team-empty-page">
        <div className="gc-empty">
          <strong>{t("Crie um projeto para conversar com o time.")}</strong>
          <p className="muted">{t("Um projeto é a pasta de uma aplicação. O time trabalha nela.")}</p>
          <button className="primary" onClick={() => useUi.getState().setView("projects")}>
            {t("Criar projeto")}
          </button>
        </div>
      </main>
    );
  }
  return <TeamProject key={project.id} project={project} projects={projects} agents={agents} />;
}

function TeamProject({ project, projects, agents }: { project: Project; projects: Project[]; agents: ReturnType<typeof useAgents.getState>["agents"] }) {
  const git = useProjects((s) => s.status[project.id]?.git);
  const [squad, setSquadState] = useState<SquadKind>(() => squadOf(loadPref(`malha.squad.${project.id}`)).kind);
  const setSquad = (k: SquadKind) => {
    savePref(`malha.squad.${project.id}`, k);
    setSquadState(k);
  };
  const allMembers = useMemo(() => squadMembers(project, agents), [project, agents]);
  const members = useMemo(() => allMembers.filter((m) => squadOf(squad).roles.includes(m.role)), [allMembers, squad]);
  const validation = useMemo(() => validateGraph(squadGraph(project, allMembers, squad)), [project, allMembers, squad]);
  const labels = useMemo(() => ({ chat: t("Conversa"), ...Object.fromEntries(allMembers.map((m) => [m.nodeId, m.name])) }), [allMembers]);
  const rules = useRules(project);
  const busy = useChat((s) => s.busy);
  const nodeStatus = useRun((s) => s.nodeStatus);
  const tail = useRun((s) => s.tail);

  useEffect(() => void useProjects.getState().loadStatus(project.id), [project.id, project.repo]);
  useEffect(() => {
    if (git === undefined) return; // espera saber se é git: isolar só funciona em repositório
    void useChat.getState().open(squadGraphId(project.id), { source: () => validation, autoStart: { cwd: project.repo, isolate: git } });
  }, [project.id, project.repo, git, validation]);

  // O que cada um está fazendo agora, numa frase (a última linha do andamento dele).
  const status = Object.fromEntries(
    members.map((m) => [m.nodeId, busy && nodeStatus[m.nodeId] === "running" ? (tail[m.nodeId]?.at(-1)?.text ?? t("trabalhando…")) : undefined]),
  );

  return (
    <ChatLabels.Provider value={labels}>
      <main className="team-view">
        <ProjectTabs projects={projects} current={project} />
        {!validation.ok && <p className="field-error team-problem">{t("O time deste projeto tem um problema: {issue}", { issue: validation.issues[0] ?? "" })}</p>}
        <div className="team-body">
          <TeamSide members={members} status={status} rules={rules} squad={squad} setSquad={setSquad} busy={busy} />
          <GroupChat project={project} members={allMembers} labels={labels} rules={rules} setSquad={setSquad} />
          <WorkingNow members={members} live={busy} />
        </div>
      </main>
    </ChatLabels.Provider>
  );
}
