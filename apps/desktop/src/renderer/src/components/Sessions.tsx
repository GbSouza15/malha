import { Activity, Check, ChevronRight, Code2, FileCode, GitBranch, GitPullRequest, Globe, Plus, RotateCw, Search, Settings2, ShieldCheck, SquarePen, SquareTerminal, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { ConversationSummary, Project } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { HUES } from "../lib/monogram";
import { t } from "../lib/i18n";
import { baseName } from "../lib/projectPath";
import { ago, sessionAt, sessionStatus, visibleSessions, type SessionStatus } from "../lib/sessions";
import { squadGraphId } from "../lib/squad";
import { useActivities } from "../state/activities";
import { useChat } from "../state/chat";
import { useConsole } from "../state/console";
import { useProjects } from "../state/projects";
import { useLayout } from "../state/layout";
import { useSettings } from "../state/settings";
import { useSecurity } from "../state/security";
import { useTraffic } from "../state/traffic";
import { useUi, type WorkTab } from "../state/ui";
import { useUpdate } from "../state/update";
import { AgentAvatar } from "./AgentAvatar";

// A lista de sessões (ao lado do trilho de ícones): o que precisa de você, o que está trabalhando e, por projeto, as
// outras sessões (as conversas ativas). Ctrl+1…9 abre a sessão daquele número; Ctrl+T começa uma nova. A largura vem
// do layout.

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

type Row = { project: Project; conv: ConversationSummary; status: SessionStatus };

const PROVIDER: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex", api: "Claude · API" };

/** A lista de sessões, sem caixas: primeiro o que precisa de você, depois o que está trabalhando e, por projeto, o
 *  resto. Projetos sem sessão aberta ficam recolhidos no fim (clicar abre o projeto). */
export function SessionsSidebar() {
  const projects = useProjects((s) => s.list);
  const currentId = useProjects((s) => s.currentId);
  const view = useUi((s) => s.view);
  const width = useLayout((s) => s.sideW);
  const current = projects.find((p) => p.id === currentId) ?? null;
  const sessions = useProjectSessions(projects, current?.id ?? null);
  const actives = useActivities((s) => s.list);
  const currentConv = useChat((s) => s.current);
  const update = useUpdate((s) => s.status);
  const version = useUpdate((s) => s.info?.version);
  const provider = useSettings((s) => s.settings?.provider);
  const model = useSettings((s) => s.settings?.model);
  const [query, setQuery] = useState("");

  const q = query.trim().toLowerCase();
  const rows = useMemo<Row[]>(
    () =>
      projects.flatMap((p) =>
        visibleSessions(sessions[p.id] ?? [])
          .filter((c) => !q || c.title.toLowerCase().includes(q) || p.name.toLowerCase().includes(q))
          .map((conv) => ({ project: p, conv, status: sessionStatus(conv, actives) })),
      ),
    [projects, sessions, actives, q],
  );
  const waiting = rows.filter((r) => r.status === "waiting");
  const working = rows.filter((r) => r.status === "working");
  const byProject = projects
    .map((p) => ({ project: p, list: rows.filter((r) => r.project.id === p.id && r.status === "ready") }))
    .filter((g) => g.list.length || (g.project.id === current?.id && !q));
  const shown = new Set(byProject.map((g) => g.project.id));
  const idle = q ? [] : projects.filter((p) => !shown.has(p.id));
  // A ordem dos atalhos Ctrl+1…9 é a da tela.
  const order = [...waiting, ...working, ...byProject.flatMap((g) => g.list)];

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
      const hit = sessionAt([order.map((r) => ({ projectId: r.project.id, id: r.conv.id }))], n);
      if (!hit) return;
      e.preventDefault();
      openSession(hit.projectId, hit.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [order]);

  const inProject = (id: string) => view === "team" && current?.id === id;
  const item = (r: Row) => {
    const num = order.indexOf(r) + 1;
    const on = inProject(r.project.id) && currentConv?.id === r.conv.id;
    return (
      <li key={`${r.project.id}:${r.conv.id}`}>
        <button
          className={`sess-item status-${r.status}${on ? " on" : ""}`}
          onClick={() => openSession(r.project.id, r.conv.id)}
          aria-current={on ? "page" : undefined}
          title={`${r.conv.title}\n${r.project.name} · ${STATUS_TEXT[r.status]()}${r.conv.branch ? ` · ${r.conv.branch}` : ""}${num <= 9 ? ` · Ctrl+${num}` : ""}`}
        >
          <AgentAvatar icon={r.project.icon} name={r.project.name} size={16} />
          <span className="sess-title">{r.conv.title}</span>
          {r.conv.branch && <GitBranch size={11} className="sess-branch" aria-label={t("Numa cópia própria (worktree), na branch {branch}", { branch: r.conv.branch })} />}
          {r.status === "waiting" ? (
            <span className="sess-dot waiting" aria-label={t("precisa de você")} />
          ) : r.status === "working" ? (
            <span className="sess-dot live-dot" aria-label={t("trabalhando")} />
          ) : (
            <span className="sess-when">{ago(r.conv.updatedAt)}</span>
          )}
        </button>
      </li>
    );
  };

  return (
    <nav className="sess-rail" style={{ width }} aria-label={t("Projetos e sessões")}>
      <div className="sess-rail-head">
        <label className="sess-search">
          <Search size={13} aria-hidden />
          <span className="sr-only">{t("Buscar sessões")}</span>
          <input value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setQuery("")} placeholder={t("Buscar")} spellCheck={false} />
        </label>
        <button className="icon-btn sess-head-btn" onClick={newSession} disabled={!currentId} title={t("Nova sessão neste projeto (Ctrl+T)")} aria-label={t("Nova sessão")}>
          <SquarePen size={15} strokeWidth={1.6} />
        </button>
        <button
          className="icon-btn sess-head-btn"
          onClick={() => {
            useUi.getState().setView("team");
            useUi.getState().setReviewPick(true);
          }}
          disabled={!currentId}
          title={t("Revisar um PR do GitHub ou uma branch com o Revisor")}
          aria-label={t("Revisar branch ou PR")}
        >
          <GitPullRequest size={15} strokeWidth={1.6} />
        </button>
      </div>
      <div className="sess-list">
        {waiting.length > 0 && (
          <section className="sess-group">
            <h3 className="sess-group-label">{t("Precisa de você")}</h3>
            <ul className="sess-items">{waiting.map(item)}</ul>
          </section>
        )}
        {working.length > 0 && (
          <section className="sess-group">
            <h3 className="sess-group-label">{t("Trabalhando")}</h3>
            <ul className="sess-items">{working.map(item)}</ul>
          </section>
        )}
        {byProject.map(({ project: p, list }) => (
          <section key={p.id} className={`sess-group${p.id === current?.id ? " on" : ""}`}>
            <div className="sess-group-head">
              <button
                className="sess-group-label"
                onClick={() => {
                  useProjects.getState().select(p.id);
                  useUi.getState().setView("team");
                }}
                title={p.repo}
              >
                {p.name}
              </button>
              {p.id === current?.id && (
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
              {inProject(p.id) && !currentConv && (
                <li>
                  <button className="sess-item on" aria-current="page">
                    <AgentAvatar icon={p.icon} name={p.name} size={16} />
                    <span className="sess-title">{t("Nova sessão")}</span>
                  </button>
                </li>
              )}
              {list.map(item)}
              {!list.length && !(inProject(p.id) && !currentConv) && !rows.some((r) => r.project.id === p.id) && <li className="sess-none">{t("nenhuma sessão aberta")}</li>}
            </ul>
          </section>
        ))}
        {(idle.length > 0 || !q) && (
          <section className="sess-group sess-idle">
            {idle.map((p) => (
              <button
                key={p.id}
                className="sess-idle-project"
                onClick={() => {
                  useProjects.getState().select(p.id);
                  useUi.getState().setView("team");
                }}
                title={p.repo}
              >
                <ChevronRight size={12} aria-hidden /> {p.name}
              </button>
            ))}
            <button className="sess-idle-project" onClick={() => void addProject()} title={t("Adicionar um projeto (escolher a pasta)")}>
              <Plus size={12} aria-hidden /> {t("Adicionar projeto")}
            </button>
          </section>
        )}
        {q && !rows.length && <p className="sess-none">{t("Nenhuma sessão com “{q}”.", { q: query.trim() })}</p>}
      </div>
      <div className="sidebar-foot">
        {update.state === "ready" && (
          <button className="primary update-btn" onClick={() => void useUpdate.getState().install()} title={t("A atualização já foi baixada")}>
            <RotateCw size={14} aria-hidden /> {t("Atualizar para v{version}", { version: update.version })}
          </button>
        )}
        <div className="sess-foot-row">
          {provider && (
            <button className="sess-source" onClick={() => useUi.getState().setSettings(true)} title={t("Fonte de IA e modelo (Configurações)")}>
              {PROVIDER[provider] ?? provider}
              {model ? ` · ${model}` : ""}
            </button>
          )}
          <span className="spacer" />
          {version && (
            <button className="version" onClick={() => void useUpdate.getState().check()} title={t("Procurar atualizações")}>
              {/^\d/.test(version) ? `v${version}` : version}
              {update.state === "downloading" && t(" · baixando v{version} {percent}%", { version: update.version, percent: update.percent })}
              {update.state === "available" && t(" · baixando v{version}…", { version: update.version })}
              {update.state === "error" && t(" · falha ao atualizar")}
            </button>
          )}
        </div>
      </div>
    </nav>
  );
}

const TABS: Array<{ id: WorkTab; label: () => string; icon: ReactNode }> = [
  { id: "code", label: () => t("Código"), icon: <FileCode size={14} aria-hidden /> },
  { id: "editor", label: () => t("Editor"), icon: <Code2 size={14} aria-hidden /> },
  { id: "terminal", label: () => t("Terminal"), icon: <SquareTerminal size={14} aria-hidden /> },
  { id: "browser", label: () => t("Navegador"), icon: <Globe size={14} aria-hidden /> },
  { id: "security", label: () => t("Segurança"), icon: <ShieldCheck size={14} aria-hidden /> },
  { id: "traffic", label: () => t("Tráfego"), icon: <Activity size={14} aria-hidden /> },
];

/** As abas da mesa de trabalho (ao lado da conversa): Código, Terminal e Navegador. Um ponto indica que há algo
 *  rodando ali (o app do projeto no terminal, um agente usando o navegador). */
export function WorkTabs({ project, browserBusy, extra }: { project: Project; browserBusy: boolean; extra?: ReactNode }) {
  const tab = useUi((s) => s.sessionTab);
  const procs = useConsole((s) => s.procs);
  const running = Object.values(procs).some((p) => p.projectId === project.id && p.running);
  const scanning = useSecurity((s) => s.busy[project.id] !== undefined);
  const recording = useTraffic((s) => s.recording);
  const live: Partial<Record<WorkTab, boolean>> = { terminal: running, browser: browserBusy, security: scanning, traffic: recording };
  return (
    <div className="work-tabs" role="tablist" aria-label={t("Abas da sessão")}>
      {TABS.map((x) => (
        <button key={x.id} role="tab" aria-selected={tab === x.id} aria-label={x.label()} title={x.label()} className={`work-tab${tab === x.id ? " on" : ""}`} onClick={() => useUi.getState().setSessionTab(x.id)}>
          {x.icon} <span className="work-tab-label">{x.label()}</span>
          {live[x.id] && <span className="live-dot" aria-hidden />}
        </button>
      ))}
      <span className="spacer" />
      {extra}
    </div>
  );
}
