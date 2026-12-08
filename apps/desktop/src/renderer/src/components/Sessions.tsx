import { Check, FileCode, GitBranch, Globe, Plus, RotateCw, Settings2, SquareTerminal, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { ConversationSummary, Project } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { HUES } from "../lib/monogram";
import { t } from "../lib/i18n";
import { baseName } from "../lib/projectPath";
import { ago, sessionAt, sessionStatus, visibleSessions, type SessionStatus } from "../lib/sessions";
import { squadGraphId, squadOf } from "../lib/squad";
import { useActivities } from "../state/activities";
import { useAgents } from "../state/agents";
import { useChat } from "../state/chat";
import { useConsole } from "../state/console";
import { useProjects } from "../state/projects";
import { useLayout } from "../state/layout";
import { useUi, type WorkTab } from "../state/ui";
import { useUpdate } from "../state/update";
import { AgentAvatar } from "./AgentAvatar";

// A lista de sessões (ao lado do trilho de ícones): os projetos e, em cada um, as sessões (as conversas ativas) com o
// estado de cada uma. Ctrl+1…9 abre a sessão daquele número; Ctrl+T começa uma nova. A largura vem do layout.

export const STATUS_TEXT: Record<SessionStatus, () => string> = {
  waiting: () => t("precisa de você"),
  working: () => t("trabalhando"),
  ready: () => t("pronta"),
};

export function StatusMark({ status }: { status: SessionStatus }) {
  if (status === "waiting") return <TriangleAlert size={12} className="sess-mark waiting" aria-hidden />;
  if (status === "working") return <span className="sess-mark working live-dot" aria-hidden />;
  return <Check size={12} className="sess-mark ready" aria-hidden />;
}

/** As conversas de cada projeto: a do projeto aberto vem ao vivo do chat; as outras, do main (recarregadas quando algo
 *  começa ou termina). */
export function useProjectSessions(projects: Project[], currentId: string | null): Record<string, ConversationSummary[]> {
  const live = useChat((s) => s.conversations);
  const liveGraph = useChat((s) => s.graphId);
  const actives = useActivities((s) => s.list);
  const [others, setOthers] = useState<Record<string, ConversationSummary[]>>({});
  const key = actives.map((r) => `${r.runId}:${r.waiting}`).join(",");
  const ids = projects.map((p) => p.id).join(",");
  useEffect(() => {
    let alive = true;
    // O projeto aberto vem da conversa carregada; antes dela carregar (o app abre no Início), busca como os outros.
    const loaded = currentId && liveGraph === squadGraphId(currentId) ? currentId : null;
    const rest = projects.filter((p) => p.id !== loaded);
    void Promise.all(rest.map((p) => bridge.chat.list(squadGraphId(p.id)).then((l) => [p.id, l] as const, () => [p.id, []] as const))).then((pairs) => {
      if (alive) setOthers(Object.fromEntries(pairs));
    });
    return () => {
      alive = false;
    };
    // `projects` muda de identidade a cada carga; `ids` diz quando mudou de verdade.
  }, [ids, currentId, key, liveGraph]);
  return useMemo(() => ({ ...others, ...(currentId && liveGraph === squadGraphId(currentId) ? { [currentId]: live } : {}) }), [others, live, liveGraph, currentId]);
}

/** Abre uma sessão: no projeto aberto, direto; noutro, troca de projeto e abre quando ele carregar. */
export function openSession(projectId: string, conversationId: string | null) {
  const chat = useChat.getState();
  useUi.getState().setView("team");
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
  ui.setView("team");
  ui.setSessionTab("chat");
  requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".team-input textarea")?.focus());
}

/** Um projeto novo a partir de uma pasta: o nome vem dela e ele já abre. */
export async function addProject(): Promise<boolean> {
  const dir = await bridge.pickDirectory();
  if (!dir) return false;
  const p = await useProjects.getState().save({ name: baseName(dir), repo: dir, icon: HUES[Math.floor(Math.random() * HUES.length)]!.id });
  if (!p) return false;
  useProjects.getState().select(p.id);
  useUi.getState().setView("team");
  return true;
}

export function SessionsSidebar() {
  const projects = useProjects((s) => s.list);
  const currentId = useProjects((s) => s.currentId);
  const agents = useAgents((s) => s.agents);
  const view = useUi((s) => s.view);
  const width = useLayout((s) => s.sideW);
  const current = projects.find((p) => p.id === currentId) ?? null;
  const sessions = useProjectSessions(projects, current?.id ?? null);
  const actives = useActivities((s) => s.list);
  const currentConv = useChat((s) => s.current);
  const groups = useMemo(() => projects.map((p) => ({ project: p, list: visibleSessions(sessions[p.id] ?? []) })), [projects, sessions]);
  const update = useUpdate((s) => s.status);
  const version = useUpdate((s) => s.info?.version);

  // Ctrl+1…9 e Ctrl+T.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() === "t") {
        e.preventDefault();
        if (useProjects.getState().currentId) newSession();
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
    <nav className="sess-rail" style={{ width }} aria-label={t("Projetos e sessões")}>
      <div className="sess-rail-head">
        <span className="team-label">{t("Sessões")}</span>
        <button className="icon-btn" onClick={() => void addProject()} title={t("Adicionar um projeto (escolher a pasta)")} aria-label={t("Adicionar projeto")}>
          <Plus size={15} />
        </button>
      </div>
      <div className="sess-list">
        {groups.map(({ project: p, list }) => {
          const isCurrent = p.id === current?.id;
          const lead = squadOf(p, agents).lead.name;
          const waiting = list.some((c) => sessionStatus(c, actives) === "waiting");
          const inSession = isCurrent && view === "team";
          return (
            <section key={p.id} className={`sess-project${isCurrent ? " on" : ""}`}>
              <div className="sess-project-row">
                <button
                  className="sess-project-head"
                  onClick={() => {
                    useProjects.getState().select(p.id);
                    useUi.getState().setView("team");
                  }}
                  title={p.repo}
                  aria-current={isCurrent ? "true" : undefined}
                >
                  <AgentAvatar icon={p.icon} name={p.name} size={18} />
                  <span className="sess-project-name">{p.name}</span>
                  {waiting && <TriangleAlert size={12} className="sess-mark waiting" aria-label={t("precisa de você")} />}
                </button>
                {isCurrent && (
                  <>
                    <button className="icon-btn sess-project-btn" onClick={() => useUi.getState().setProjectOpen(true)} title={t("Configurar o projeto: time, regras e conferências")} aria-label={t("Configurar o projeto")}>
                      <Settings2 size={13} />
                    </button>
                    <button className="icon-btn sess-project-btn" onClick={newSession} title={t("Nova sessão neste projeto (Ctrl+T)")} aria-label={t("Nova sessão")}>
                      <Plus size={13} />
                    </button>
                  </>
                )}
              </div>
              <ul className="sess-items">
                {inSession && !currentConv && (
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
                  const on = inSession && currentConv?.id === c.id;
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
                {!list.length && !inSession && <li className="sess-none muted">{t("nenhuma sessão aberta")}</li>}
              </ul>
            </section>
          );
        })}
        {projects.length === 0 && <p className="sess-none muted">{t("Nenhum projeto ainda.")}</p>}
      </div>
      <div className="sidebar-foot">
        {update.state === "ready" && (
          <button className="primary update-btn" onClick={() => void useUpdate.getState().install()} title={t("A atualização já foi baixada")}>
            <RotateCw size={14} aria-hidden /> {t("Atualizar para v{version}", { version: update.version })}
          </button>
        )}
        {version && (
          <button className="version" onClick={() => void useUpdate.getState().check()} title={t("Procurar atualizações")}>
            Malha {/^\d/.test(version) ? `v${version}` : version}
            {update.state === "downloading" && t(" · baixando v{version} {percent}%", { version: update.version, percent: update.percent })}
            {update.state === "available" && t(" · baixando v{version}…", { version: update.version })}
            {update.state === "error" && t(" · falha ao atualizar")}
          </button>
        )}
      </div>
    </nav>
  );
}

const TABS: Array<{ id: WorkTab; label: () => string; icon: ReactNode }> = [
  { id: "code", label: () => t("Código"), icon: <FileCode size={14} aria-hidden /> },
  { id: "terminal", label: () => t("Terminal"), icon: <SquareTerminal size={14} aria-hidden /> },
  { id: "browser", label: () => t("Navegador"), icon: <Globe size={14} aria-hidden /> },
];

/** As abas da mesa de trabalho (ao lado da conversa): Código, Terminal e Navegador. Um ponto indica que há algo
 *  rodando ali (o app do projeto no terminal, um agente usando o navegador). */
export function WorkTabs({ project, browserBusy, extra }: { project: Project; browserBusy: boolean; extra?: ReactNode }) {
  const tab = useUi((s) => s.sessionTab);
  const procs = useConsole((s) => s.procs);
  const running = Object.values(procs).some((p) => p.projectId === project.id && p.running);
  const live: Partial<Record<WorkTab, boolean>> = { terminal: running, browser: browserBusy };
  return (
    <div className="work-tabs" role="tablist" aria-label={t("Abas da sessão")}>
      {TABS.map((x) => (
        <button key={x.id} role="tab" aria-selected={tab === x.id} className={`work-tab${tab === x.id ? " on" : ""}`} onClick={() => useUi.getState().setSessionTab(x.id)}>
          {x.icon} {x.label()}
          {live[x.id] && <span className="live-dot" aria-hidden />}
        </button>
      ))}
      <span className="spacer" />
      {extra}
    </div>
  );
}
