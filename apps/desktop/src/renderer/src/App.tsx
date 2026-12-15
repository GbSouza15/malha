import { TALK_GRAPH_ID } from "../../shared/api";
import { useTalk } from "./state/talk";
import { TalkView } from "./components/TalkView";
import { X } from "lucide-react";
import { useEffect } from "react";
import { AgentsView } from "./components/AgentsView";
import { SecurityView } from "./components/SecurityView";
import { ScheduledView } from "./components/ScheduledView";
import { HomeView } from "./components/Home";
import { TeamView } from "./components/TeamView";
import { newSession, openSession, SessionsSidebar } from "./components/Sessions";
import { squadGraphId } from "./lib/squad";
import { IconRail, Splitter, TitleBar } from "./components/Shell";
import { CommandPalette } from "./components/CommandPalette";
import { GateDialog, PermissionDialog, QuestionDialog } from "./components/Dialogs";
import { SettingsDialog } from "./components/SettingsDialog";
import { GitHubSetupDialog } from "./components/GitHubSetup";
import { SonarSetupDialog } from "./components/SonarSetup";
import { ClaudeLoginBanner, ClaudeLoginDialog } from "./components/ClaudeLogin";
import { t } from "./lib/i18n";
import { bridge } from "./lib/bridge";
import { initActivities } from "./state/activities";
import { useAgents } from "./state/agents";
import { initChatListeners } from "./state/chat";
import { useClaudeAuth } from "./state/claudeAuth";
import { useLayout } from "./state/layout";
import { initConsoleListeners } from "./state/console";
import { useProjects } from "./state/projects";
import { initRunListeners } from "./state/run";
import { useSettings } from "./state/settings";
import { useUi } from "./state/ui";
import { useUpdate } from "./state/update";

// O Malha enxuto: a barra de título em cima (com as sessões abertas em abas); à esquerda, o trilho de ícones; no painel
// arredondado, a lista de sessões e, no resto, a sessão
// aberta (Conversa ao lado da mesa de trabalho: Código, Terminal, Navegador; e o Fio do time) ou os Agentes. Os
// painéis se redimensionam e se escondem (botão Layout). As configurações abrem por cima.

function Notice() {
  const notice = useUi((s) => s.notice);
  const notify = useUi((s) => s.notify);
  if (!notice) return null;
  return (
    <div className={`notice notice-${notice.kind}`} role={notice.kind === "error" ? "alert" : "status"}>
      <span>{notice.text}</span>
      <button className="icon-btn" onClick={() => notify(null)} aria-label={t("Fechar aviso")}>
        <X size={15} />
      </button>
    </div>
  );
}

export function App() {
  const view = useUi((s) => s.view);
  // No primeiro uso (nenhum projeto ainda) a lista de sessões vazia só ocuparia espaço: a tela de boas-vindas fica sozinha.
  const firstUse = useProjects((s) => s.loaded && s.list.length === 0);
  // Nos Agentes, a lista é a dos agentes (dentro da própria tela).
  const showSide = useLayout((s) => s.showSide) && !firstUse && view !== "agents" && view !== "security";

  useEffect(() => initRunListeners(), []);
  useEffect(() => initActivities(), []);
  useEffect(() => initChatListeners(), []);
  useEffect(() => initConsoleListeners(), []);
  useEffect(() => void useProjects.getState().load(), []);
  useEffect(() => void useAgents.getState().load(), []);
  useEffect(() => useUpdate.getState().init(), []);
  useEffect(() => void useSettings.getState().load(), []);
  useEffect(() => useClaudeAuth.getState().init(), []);
  // Os atalhos do entalhe chegam aqui depois que a janela aparece
  useEffect(
    () =>
      bridge.ui.onNavigate((action) => {
        if (action === "agents") useUi.getState().setView("agents");
        else if (action === "login") useClaudeAuth.getState().openDialog(true);
        else if (action === "settings") useUi.getState().setSettings(true);
        else {
          useUi.getState().setView("team");
          if (action === "newSession" && useProjects.getState().currentId) newSession();
        }
      }),
    [],
  );
  // Clique numa notificação da bandeja: abre a sessão que pediu atenção ou terminou
  useEffect(
    () =>
      bridge.ui.onOpenSession(({ graphId, conversationId }) => {
        const project = useProjects.getState().list.find((p) => squadGraphId(p.id) === graphId);
        if (project) openSession(project.id, conversationId);
        else if (graphId === TALK_GRAPH_ID) {
          useUi.getState().setView("talk");
          void useTalk.getState().load().then(() => useTalk.getState().select(conversationId));
        } else useUi.getState().setView("team");
      }),
    [],
  );
  useEffect(() => {
    document.title = "Malha";
  }, []);

  return (
    <div className="app">
      <TitleBar />
      <div className="app-body">
        <IconRail />
        <div className="app-shell">
          {showSide && view !== "talk" && (
            <>
              <SessionsSidebar />
              <Splitter axis="x" size="sideW" label={t("Largura da lista de sessões")} />
            </>
          )}
          <div className="app-main">{view === "talk" ? <TalkView /> : view === "agents" ? <AgentsView /> : view === "security" ? <SecurityView /> : view === "scheduled" ? <ScheduledView /> : view === "home" ? <HomeView /> : <TeamView />}</div>
        </div>
      </div>
      <Notice />
      <ClaudeLoginBanner />
      <ClaudeLoginDialog />
      <SonarSetupDialog />
      <GitHubSetupDialog />
      <GateDialog />
      <PermissionDialog />
      <QuestionDialog />
      <SettingsDialog />
      <CommandPalette />
    </div>
  );
}
