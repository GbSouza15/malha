import { ReactFlowProvider } from "@xyflow/react";
import { X } from "lucide-react";
import { useEffect } from "react";
import { AccountDialog } from "./components/AccountDialog";
import { Canvas } from "./components/Canvas";
import { AgentsView } from "./components/AgentsView";
import { HomeView } from "./components/home/HomeView";
import { ChatPanel } from "./components/ChatPanel";
import { TeamView } from "./components/TeamView";
import { TriggersView } from "./components/TriggersView";
import { UsageView } from "./components/UsageView";
import { ReviewView } from "./components/ReviewView";
import { TimelineView } from "./components/TimelineView";
import { TicketsView } from "./components/TicketsView";
import { McpView } from "./components/McpView";
import { ActionsView } from "./components/ActionsView";
import { StoreView } from "./components/StoreView";
import { CommandPalette } from "./components/CommandPalette";
import { PhoneView } from "./components/PhoneView";
import { initTelegramInbox } from "./lib/telegramInbox";
import { ProjectsView } from "./components/ProjectsView";
import { useProjects } from "./state/projects";
import { GateDialog, PermissionDialog, RunDialog } from "./components/Dialogs";
import { ReportDialog } from "./components/ReportDialog";
import { HistoryDialog } from "./components/HistoryDialog";
import { SettingsDialog } from "./components/SettingsDialog";
import { TemplatesDialog } from "./components/TemplatesDialog";
import { Inspector } from "./components/Inspector";
import { CanvasTools } from "./components/CanvasTools";
import { RunPanel } from "./components/RunPanel";
import { Sidebar } from "./components/Sidebar";
import { useChatMode } from "./lib/chatMode";
import { t } from "./lib/i18n";
import { newDocument, openDocument, openDroppedFile, saveDocument } from "./lib/commands";
import { bridge } from "./lib/bridge";
import { useActivities } from "./state/activities";
import { useEditor } from "./state/editor";
import { useAgents } from "./state/agents";
import { TranscriptPanel } from "./components/Transcript";
import { SonarSetupDialog } from "./components/SonarSetup";
import { GitHubSetupDialog } from "./components/GitHubSetup";
import { initChatListeners } from "./state/chat";
import { initConsoleListeners } from "./state/console";
import { initRunListeners } from "./state/run";
import { initActivities } from "./state/activities";
import { ActivitiesPanel } from "./components/ActivitiesPanel";
import { PackageDialog, usePackages } from "./components/PackageDialog";
import { initTriggerListeners } from "./state/triggers";
import { useUi } from "./state/ui";
import { useAccount } from "./state/account";
import { useSettings } from "./state/settings";
import { useUpdate } from "./state/update";
import { useClaudeAuth } from "./state/claudeAuth";
import { ClaudeLoginBanner, ClaudeLoginDialog } from "./components/ClaudeLogin";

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
  const name = useEditor((s) => s.meta.name);
  const dirty = useEditor((s) => s.dirty);

  const view = useUi((s) => s.view);
  const chatHidden = useUi((s) => s.chatHidden);
  const navCollapsed = useUi((s) => s.navCollapsed);
  const conversation = useChatMode() !== null && view === "pipelines" && !chatHidden;

  useEffect(() => initRunListeners(), []);
  useEffect(() => initActivities(), []);
  useEffect(() => void useProjects.getState().load(), []);
  useEffect(() => initChatListeners(), []);
  useEffect(() => initTelegramInbox(), []);
  useEffect(() => initConsoleListeners(), []);
  useEffect(() => initTriggerListeners(), []);
  useEffect(() => void useAgents.getState().load(), []);
  useEffect(() => useUpdate.getState().init(), []);
  useEffect(() => void useSettings.getState().load(), []);
  useEffect(() => useClaudeAuth.getState().init(), []);
  // Os atalhos do entalhe chegam aqui depois que a janela aparece
  useEffect(
    () =>
      bridge.ui.onNavigate((action) => {
        if (action === "newPipeline") {
          useUi.getState().setView("pipelines");
          newDocument();
        } else if (action === "agents") useUi.getState().setView("agents");
        else if (action === "usage") useUi.getState().setView("usage");
        else if (action === "activities") useActivities.getState().setOpen(true);
        else if (action === "login") useClaudeAuth.getState().openDialog(true);
      }),
    [],
  );
  useEffect(() => {
    void useAccount.getState().load();
    return useAccount.getState().listen();
  }, []);

  useEffect(() => {
    document.title = `${dirty ? "● " : ""}${name} — Malha`;
  }, [name, dirty]);

  // Soltar um .json sobre a janela abre o pipeline. Sem isso o navegador tentaria navegar até o arquivo.
  useEffect(() => {
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;
    const onDragOver = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      const file = e.dataTransfer?.files[0];
      // Um pacote do Malha abre a importação; o resto, como pipeline
      if (file && /\.malha$/i.test(file.name)) void file.text().then((text) => usePackages.getState().open(text));
      else if (file) void openDroppedFile(file);
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, []);

  // Atalhos: Ctrl+S salva (Shift = Salvar como), Ctrl+O abre.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (key === "f" && useUi.getState().view === "pipelines") {
        e.preventDefault();
        useUi.getState().setSearch(true);
      } else if (key === "s") {
        e.preventDefault();
        void saveDocument(e.shiftKey);
      } else if (key === "o") {
        e.preventDefault();
        void openDocument();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <ReactFlowProvider>
      <div className={`app${conversation ? " has-chat" : ""}${navCollapsed ? " nav-collapsed" : ""}`}>
        <Sidebar />
        {view === "home" ? (
          <HomeView />
        ) : view === "team" ? (
          <TeamView />
        ) : view === "agents" ? (
          <AgentsView />
        ) : view === "projects" ? (
          <ProjectsView />
        ) : view === "review" ? (
          <ReviewView />
        ) : view === "tools" ? (
          <McpView />
        ) : view === "actions" ? (
          <ActionsView />
        ) : view === "store" ? (
          <StoreView />
        ) : view === "phone" ? (
          <PhoneView />
        ) : view === "tickets" ? (
          <TicketsView />
        ) : view === "timeline" ? (
          <TimelineView />
        ) : view === "triggers" ? (
          <TriggersView />
        ) : view === "usage" ? (
          <UsageView />
        ) : (
          <>
            <main className="main">
              <div className="stage">
                <Canvas />
                <CanvasTools />
                <Inspector />
                <TranscriptPanel />
              </div>
              <RunPanel />
            </main>
            <ChatPanel />
          </>
        )}
        <Notice />
        <ClaudeLoginBanner />
        <ClaudeLoginDialog />
        <RunDialog />
        <SonarSetupDialog />
        <GitHubSetupDialog />
        <ActivitiesPanel />
        <PackageDialog />
        <GateDialog />
        <PermissionDialog />
        <ReportDialog />
        <HistoryDialog />
        <SettingsDialog />
        <CommandPalette />
        <TemplatesDialog />
        <AccountDialog />
      </div>
    </ReactFlowProvider>
  );
}
