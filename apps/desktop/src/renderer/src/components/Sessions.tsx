import { Check, Columns2, FileCode, GitBranch, Globe, MessagesSquare, Play, Plus, SquareTerminal, TriangleAlert, Users } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { AgentProfile } from "@malha/conversation";
import type { ConversationSummary, Project } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { t } from "../lib/i18n";
import { ago, sessionAt, sessionStatus, visibleSessions, type SessionStatus } from "../lib/sessions";
import { squadGraphId, squadOf } from "../lib/squad";
import { useActivities } from "../state/activities";
import { useChat } from "../state/chat";
import { useConsole } from "../state/console";
import { useProjects } from "../state/projects";
import { useUi, type SessionTab } from "../state/ui";
import { AgentAvatar } from "./cosmos/AgentAvatar";

// A barra de sessões da Conversa: os projetos e, em cada um, as conversas ativas (sessões) com o estado de cada uma.
// Ctrl+1…9 abre a sessão daquele número; Ctrl+T começa uma nova no projeto aberto.

const STATUS_TEXT: Record<SessionStatus, () => string> = {
  waiting: () => t("precisa de você"),
  working: () => t("trabalhando"),
  ready: () => t("pronta"),
};

function StatusMark({ status }: { status: SessionStatus }) {
  if (status === "waiting") return <TriangleAlert size={12} className="sess-mark waiting" aria-hidden />;
  if (status === "working") return <span className="sess-mark working live-dot" aria-hidden />;
  return <Check size={12} className="sess-mark ready" aria-hidden />;
}

/** As conversas de cada projeto: a do projeto aberto vem ao vivo do chat; as outras, do main (recarregadas quando algo
 *  começa ou termina). */
function useProjectSessions(projects: Project[], currentId: string): Record<string, ConversationSummary[]> {
  const live = useChat((s) => s.conversations);
  const liveGraph = useChat((s) => s.graphId);
  const actives = useActivities((s) => s.list);
  const [others, setOthers] = useState<Record<string, ConversationSummary[]>>({});
  const key = actives.map((r) => `${r.runId}:${r.waiting}`).join(",");
  const ids = projects.map((p) => p.id).join(",");
  useEffect(() => {
    let alive = true;
    const rest = projects.filter((p) => p.id !== currentId);
    void Promise.all(rest.map((p) => bridge.chat.list(squadGraphId(p.id)).then((l) => [p.id, l] as const, () => [p.id, []] as const))).then((pairs) => {
      if (alive) setOthers(Object.fromEntries(pairs));
    });
    return () => {
      alive = false;
    };
    // `projects` muda de identidade a cada carga; `ids` diz quando mudou de verdade.
  }, [ids, currentId, key]);
  return useMemo(() => ({ ...others, ...(liveGraph === squadGraphId(currentId) ? { [currentId]: live } : {}) }), [others, live, liveGraph, currentId]);
}

/** Abre uma sessão: no projeto aberto, direto; noutro, troca de projeto e abre quando ele carregar. */
function openSession(projectId: string, conversationId: string | null) {
  const chat = useChat.getState();
  if (projectId === useProjects.getState().currentId) {
    if (chat.current?.id !== conversationId) void chat.select(conversationId);
  } else {
    chat.want(conversationId);
    useProjects.getState().select(projectId);
  }
}

/** Começa uma sessão nova no projeto aberto: a conversa em branco, pronta para o primeiro pedido. */
export function newSession() {
  void useChat.getState().select(null);
  const ui = useUi.getState();
  if (!ui.sessionSplit) ui.setSessionTab("chat");
  requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".team-input textarea")?.focus());
}

export function SessionRail({ projects, current, agents }: { projects: Project[]; current: Project; agents: AgentProfile[] }) {
  const sessions = useProjectSessions(projects, current.id);
  const actives = useActivities((s) => s.list);
  const currentConv = useChat((s) => s.current);
  const groups = useMemo(() => projects.map((p) => ({ project: p, list: visibleSessions(sessions[p.id] ?? []) })), [projects, sessions]);

  // Ctrl+1…9 e Ctrl+T, só com a Conversa na tela.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() === "t") {
        e.preventDefault();
        newSession();
        return;
      }
      const n = Number(e.key);
      if (!Number.isInteger(n) || n < 1) return;
      const hit = sessionAt(
        groups.map((g) => g.list.map((c) => ({ projectId: g.project.id, id: c.id }))),
        n,
      );
      if (!hit) return;
      e.preventDefault();
      openSession(hit.projectId, hit.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [groups]);

  let n = 0;
  return (
    <nav className="sess-rail" aria-label={t("Sessões")}>
      <div className="sess-rail-head">
        <span className="team-label">{t("Sessões")}</span>
        <button className="icon-btn" onClick={newSession} title={t("Nova sessão neste projeto (Ctrl+T)")} aria-label={t("Nova sessão")}>
          <Plus size={15} />
        </button>
      </div>
      <div className="sess-list">
        {groups.map(({ project: p, list }) => {
          const isCurrent = p.id === current.id;
          const lead = squadOf(p, agents).lead.name;
          const waiting = list.some((c) => sessionStatus(c, actives) === "waiting");
          return (
            <section key={p.id} className={`sess-project${isCurrent ? " on" : ""}`}>
              <button className="sess-project-head" onClick={() => useProjects.getState().select(p.id)} title={p.repo} aria-current={isCurrent ? "true" : undefined}>
                <AgentAvatar icon={p.icon} size={18} still />
                <span className="sess-project-name">{p.name}</span>
                {waiting && <TriangleAlert size={12} className="sess-mark waiting" aria-label={t("precisa de você")} />}
              </button>
              <ul className="sess-items">
                {isCurrent && !currentConv && (
                  <li>
                    <button className="sess-item on" aria-current="true">
                      <span className="sess-item-top">
                        <Plus size={12} className="sess-mark" aria-hidden />
                        <span className="sess-title">{t("Nova sessão")}</span>
                      </span>
                      <span className="sess-meta">{t("escreva o primeiro pedido")}</span>
                    </button>
                  </li>
                )}
                {list.map((c) => {
                  const status = sessionStatus(c, actives);
                  const num = ++n;
                  const on = isCurrent && currentConv?.id === c.id;
                  return (
                    <li key={c.id}>
                      <button className={`sess-item status-${status}${on ? " on" : ""}`} onClick={() => openSession(p.id, c.id)} aria-current={on ? "true" : undefined} title={`${c.title}\n${STATUS_TEXT[status]()}${num <= 9 ? ` · Ctrl+${num}` : ""}`}>
                        <span className="sess-item-top">
                          <StatusMark status={status} />
                          <span className="sess-title">{c.title}</span>
                          {num <= 9 && <kbd className="sess-kbd">{num}</kbd>}
                        </span>
                        <span className="sess-meta">
                          <span className={`sess-state ${status}`}>{STATUS_TEXT[status]()}</span>
                          <span>· {lead}</span>
                          <span>· {ago(c.updatedAt)}</span>
                          {c.branch && (
                            <span className="sess-branch" title={t("Numa cópia própria (worktree), na branch {branch}", { branch: c.branch })}>
                              <GitBranch size={10} aria-hidden /> {c.branch}
                            </span>
                          )}
                        </span>
                      </button>
                    </li>
                  );
                })}
                {!list.length && !isCurrent && <li className="sess-none muted">{t("nenhuma sessão aberta")}</li>}
              </ul>
            </section>
          );
        })}
      </div>
      <button className="sess-add-project link-btn" onClick={() => useUi.getState().setView("projects")}>
        <Plus size={13} aria-hidden /> {t("projeto")}
      </button>
    </nav>
  );
}

const TABS: Array<{ id: SessionTab; label: () => string; icon: ReactNode }> = [
  { id: "chat", label: () => t("Conversa"), icon: <MessagesSquare size={14} aria-hidden /> },
  { id: "terminal", label: () => t("Terminal"), icon: <SquareTerminal size={14} aria-hidden /> },
  { id: "app", label: () => t("App"), icon: <Play size={14} aria-hidden /> },
  { id: "browser", label: () => t("Navegador"), icon: <Globe size={14} aria-hidden /> },
  { id: "changes", label: () => t("Mudanças"), icon: <FileCode size={14} aria-hidden /> },
  { id: "team", label: () => t("Time"), icon: <Users size={14} aria-hidden /> },
];

/** As abas da sessão e o botão de dividir a tela (a Conversa à esquerda, a aba escolhida à direita). */
export function SessionTabs({ project, browserBusy }: { project: Project; browserBusy: boolean }) {
  const tab = useUi((s) => s.sessionTab);
  const split = useUi((s) => s.sessionSplit);
  const procs = useConsole((s) => s.procs);
  const mine = Object.values(procs).filter((p) => p.projectId === project.id && p.running);
  const live: Partial<Record<SessionTab, boolean>> = {
    app: mine.some((p) => p.kind === "app"),
    terminal: mine.some((p) => p.kind === "cmd"),
    browser: browserBusy,
  };
  // Dividida, a Conversa já está à esquerda: a aba dela fica marcada junto com a da direita.
  const isOn = (id: SessionTab) => tab === id || (split && id === "chat");
  return (
    <div className="sess-tabs" role="tablist" aria-label={t("Abas da sessão")}>
      {TABS.map((x) => (
        <button key={x.id} role="tab" aria-selected={isOn(x.id)} className={`sess-tab${isOn(x.id) ? " on" : ""}`} onClick={() => useUi.getState().setSessionTab(x.id)}>
          {x.icon} {x.label()}
          {live[x.id] && <span className="live-dot" aria-hidden />}
        </button>
      ))}
      <span className="spacer" />
      <button
        className={`icon-btn sess-split${split ? " on" : ""}`}
        onClick={() => useUi.getState().setSessionSplit(!split)}
        aria-pressed={split}
        title={split ? t("Uma aba por vez") : t("Dividir: a conversa à esquerda e a aba escolhida à direita")}
        aria-label={t("Dividir a tela")}
      >
        <Columns2 size={15} />
      </button>
    </div>
  );
}
