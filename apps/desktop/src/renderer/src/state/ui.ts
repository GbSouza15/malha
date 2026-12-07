import { flushSync } from "react-dom";
import { create } from "zustand";
import { loadPref, savePref } from "../lib/prefs";
import { loadHomePrefs } from "../lib/home";

export type Notice = { kind: "error" | "info"; text: string };
/** As áreas do app. Pipelines é a de sempre; Agentes e Uso são módulos a mais. */
export type AppView = "home" | "team" | "projects" | "pipelines" | "agents" | "actions" | "store" | "phone" | "review" | "tickets" | "timeline" | "tools" | "triggers" | "usage";
/** O que um arrastar ou clique no canvas faz. "hand" é o jeito de sempre: arrasta a tela e move as etapas. */
/** Como as ligações são desenhadas: em ângulo (segmentos retos com cantos), retas (diagonal) ou curvas. */
export type EdgeStyle = "straight" | "step" | "curved";
const EDGE_STYLES: EdgeStyle[] = ["step", "straight", "curved"];
/** O que está aberto no modal de edição. */
export type Editing = { kind: "node" | "edge"; id: string } | null;
export type CanvasTool = "hand" | "select" | "pencil" | "note" | "text" | "rect" | "ellipse" | "diamond";
/** As abas de uma sessão da Conversa. */
export type SessionTab = "chat" | "terminal" | "app" | "browser" | "changes" | "team";
export const SESSION_TABS: SessionTab[] = ["chat", "terminal", "app", "browser", "changes", "team"];

interface UiState {
  view: AppView;
  setView(view: AppView): void;
  canvasTool: CanvasTool;
  setCanvasTool(tool: CanvasTool): void;
  searchOpen: boolean;
  setSearch(open: boolean): void;
  minimap: boolean;
  setMinimap(on: boolean): void;
  /** O menu da esquerda recolhido: só os ícones. */
  navCollapsed: boolean;
  setNavCollapsed(collapsed: boolean): void;
  /** O painel da conversa (pipeline com bloco de chat) escondido para dar espaço ao canvas. */
  chatHidden: boolean;
  setChatHidden(hidden: boolean): void;
  /** O navegador embutido aberto ao lado da Conversa (é a aba Navegador da sessão). */
  browserOpen: boolean;
  setBrowserOpen(open: boolean): void;
  /** A aba aberta na sessão e se a tela está dividida (a Conversa à esquerda, a aba à direita). */
  sessionTab: SessionTab;
  sessionSplit: boolean;
  setSessionTab(tab: SessionTab, split?: boolean): void;
  setSessionSplit(split: boolean): void;
  /** A aba com que a tela de Ações abre (a Loja manda direto para o catálogo da comunidade). */
  actionsTab: "installed" | "catalog";
  /** A paleta de comandos (Ctrl+K). */
  paletteOpen: boolean;
  /** O leitor da conversa da execução; `nodeId` mostra só o que envolve aquela etapa. */
  transcript: { nodeId: string | null } | null;
  setTranscript(v: { nodeId: string | null } | null): void;
  edgeStyle: EdgeStyle;
  setEdgeStyle(style: EdgeStyle): void;
  editing: Editing;
  setEditing(e: Editing): void;
  /** O assistente para conectar o SonarQube. */
  sonarSetupOpen: boolean;
  setSonarSetup(open: boolean): void;
  githubSetupOpen: boolean;
  setGithubSetup(open: boolean): void;
  /** Nomes dos blocos para o relatório, quando a run não é do pipeline aberto (ex.: a de um agente). */
  reportLabels: Record<string, string> | null;
  runDialogOpen: boolean;
  problemsOpen: boolean;
  historyOpen: boolean;
  settingsOpen: boolean;
  templatesOpen: boolean;
  accountOpen: boolean;
  /** Relatório da execução mostrada no painel. */
  reportOpen: boolean;
  /** Painel lateral com os ajustes do pipeline (nome, entrada, limites), quando nada está selecionado. */
  pipelinePanelOpen: boolean;
  notice: Notice | null;
  setPipelinePanel(open: boolean): void;
  /** `step`: roda só esta etapa, em vez do pipeline inteiro. */
  setRunDialog(open: boolean, step?: string | null): void;
  runDialogStep: string | null;
  setProblems(open: boolean): void;
  setHistory(open: boolean): void;
  setSettings(open: boolean): void;
  setTemplates(open: boolean): void;
  setAccount(open: boolean): void;
  setReport(open: boolean, labels?: Record<string, string> | null): void;
  notify(notice: Notice | null): void;
}

let noticeTimer: ReturnType<typeof setTimeout> | undefined;

/** Troca de área com a transição de "mergulho" (a de sair da tela de início), onde o navegador permite. */
function withTransition(apply: () => void) {
  const doc = typeof document === "undefined" ? null : (document as Document & { startViewTransition?(cb: () => void): unknown });
  const still = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!doc?.startViewTransition || still) return apply();
  doc.startViewTransition(() => flushSync(apply));
}

export const useUi = create<UiState>((set, get) => ({
  // A tela de início abre primeiro, a não ser que a pessoa tenha desligado isso nela.
  view: loadHomePrefs().onStart ? "home" : "pipelines",
  setView: (view) => {
    if (get().view === view) return;
    withTransition(() => set({ view }));
  },
  canvasTool: "hand",
  setCanvasTool: (canvasTool) => set({ canvasTool }),
  searchOpen: false,
  setSearch: (searchOpen) => set({ searchOpen }),
  // Chave nova: o padrão passou a ser "em ângulo" e a escolha antiga não vale mais.
  edgeStyle: EDGE_STYLES.find((s) => s === loadPref("malha.edgeStyle.v2")) ?? "step",
  setEdgeStyle: (edgeStyle) => {
    savePref("malha.edgeStyle.v2", edgeStyle);
    set({ edgeStyle });
  },
  sonarSetupOpen: false,
  setSonarSetup: (sonarSetupOpen) => set({ sonarSetupOpen }),
  githubSetupOpen: false,
  setGithubSetup: (githubSetupOpen) => set({ githubSetupOpen }),
  editing: null,
  setEditing: (editing) => set(editing ? { editing, pipelinePanelOpen: false } : { editing }),
  transcript: null,
  setTranscript: (transcript) => set({ transcript }),
  navCollapsed: loadPref("malha.navCollapsed") === "1",
  setNavCollapsed: (navCollapsed) => {
    savePref("malha.navCollapsed", navCollapsed ? "1" : "0");
    set({ navCollapsed });
  },
  chatHidden: loadPref("malha.chatHidden") === "1",
  setChatHidden: (chatHidden) => {
    savePref("malha.chatHidden", chatHidden ? "1" : "0");
    set({ chatHidden });
  },
  browserOpen: false,
  // Abrir o navegador = a aba Navegador ao lado da conversa; fechar volta só para a conversa.
  setBrowserOpen: (open) => {
    if (open) get().setSessionTab("browser", true);
    else if (get().sessionTab === "browser") get().setSessionTab("chat", false);
  },
  sessionTab: "chat",
  sessionSplit: loadPref("malha.sessionSplit") === "1",
  setSessionTab: (sessionTab, split) => {
    const sessionSplit = split ?? get().sessionSplit;
    savePref("malha.sessionSplit", sessionSplit ? "1" : "0");
    set({ sessionTab, sessionSplit, browserOpen: sessionTab === "browser" });
  },
  setSessionSplit: (sessionSplit) => {
    savePref("malha.sessionSplit", sessionSplit ? "1" : "0");
    set({ sessionSplit });
  },
  actionsTab: "installed",
  paletteOpen: false,
  minimap: loadPref("malha.minimap") === "1",
  setMinimap: (minimap) => {
    savePref("malha.minimap", minimap ? "1" : "0");
    set({ minimap });
  },
  reportLabels: null,
  runDialogOpen: false,
  problemsOpen: false,
  historyOpen: false,
  settingsOpen: false,
  templatesOpen: false,
  accountOpen: false,
  reportOpen: false,
  pipelinePanelOpen: false,
  notice: null,
  setPipelinePanel: (pipelinePanelOpen) => set(pipelinePanelOpen ? { pipelinePanelOpen, editing: null } : { pipelinePanelOpen }),
  setRunDialog: (runDialogOpen, step = null) => set({ runDialogOpen, runDialogStep: step }),
  runDialogStep: null,
  setProblems: (problemsOpen) => set({ problemsOpen }),
  setHistory: (historyOpen) => set({ historyOpen }),
  setSettings: (settingsOpen) => set({ settingsOpen }),
  setTemplates: (templatesOpen) => set({ templatesOpen }),
  setAccount: (accountOpen) => set({ accountOpen }),
  setReport: (reportOpen, labels = null) => set({ reportOpen, reportLabels: labels }),
  notify: (notice) => {
    clearTimeout(noticeTimer);
    set({ notice });
    if (notice) noticeTimer = setTimeout(() => set({ notice: null }), 8000);
  },
}));
