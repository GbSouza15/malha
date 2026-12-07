import { X } from "lucide-react";
import { useEffect } from "react";
import { AgentsView } from "./components/AgentsView";
import { TeamView } from "./components/TeamView";
import { AppRail, newSession } from "./components/Sessions";
import { CommandPalette } from "./components/CommandPalette";
import { GateDialog, PermissionDialog } from "./components/Dialogs";
import { SettingsDialog } from "./components/SettingsDialog";
import { GitHubSetupDialog } from "./components/GitHubSetup";
import { ClaudeLoginBanner, ClaudeLoginDialog } from "./components/ClaudeLogin";
import { t } from "./lib/i18n";
import { bridge } from "./lib/bridge";
import { initActivities } from "./state/activities";
import { useAgents } from "./state/agents";
import { initChatListeners } from "./state/chat";
import { useClaudeAuth } from "./state/claudeAuth";
import { initConsoleListeners } from "./state/console";
import { useProjects } from "./state/projects";
import { initRunListeners } from "./state/run";
import { useSettings } from "./state/settings";
import { useUi } from "./state/ui";
import { useUpdate } from "./state/update";

// O Malha enxuto: à esquerda, os projetos e as sessões; à direita, a sessão aberta (Conversa, Código, Terminal,
// Navegador) ou os Agentes. As configurações abrem por cima.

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
  useEffect(() => {
    document.title = "Malha";
  }, []);

  return (
    <div className="app">
      <AppRail />
      {view === "agents" ? <AgentsView /> : <TeamView />}
      <Notice />
      <ClaudeLoginBanner />
      <ClaudeLoginDialog />
      <GitHubSetupDialog />
      <GateDialog />
      <PermissionDialog />
      <SettingsDialog />
      <CommandPalette />
    </div>
  );
}
