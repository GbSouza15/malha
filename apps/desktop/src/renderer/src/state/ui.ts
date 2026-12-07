import { create } from "zustand";
import { loadPref, savePref } from "../lib/prefs";

export type Notice = { kind: "error" | "info"; text: string };
/** As duas telas do app: as sessões (o trabalho) e os agentes. */
export type AppView = "team" | "agents";
/** As abas de uma sessão. */
export type SessionTab = "chat" | "code" | "terminal" | "browser";
export const SESSION_TABS: SessionTab[] = ["chat", "code", "terminal", "browser"];

interface UiState {
  view: AppView;
  setView(view: AppView): void;
  /** O navegador embutido aberto ao lado da conversa (é a aba Navegador da sessão). */
  browserOpen: boolean;
  setBrowserOpen(open: boolean): void;
  /** A aba aberta na sessão e se a tela está dividida (a conversa à esquerda, a aba à direita). */
  sessionTab: SessionTab;
  sessionSplit: boolean;
  setSessionTab(tab: SessionTab, split?: boolean): void;
  setSessionSplit(split: boolean): void;
  /** As configurações do projeto aberto (time, regras, conferências). */
  projectOpen: boolean;
  setProjectOpen(open: boolean): void;
  /** A paleta de comandos (Ctrl+K). */
  paletteOpen: boolean;
  settingsOpen: boolean;
  setSettings(open: boolean): void;
  githubSetupOpen: boolean;
  setGithubSetup(open: boolean): void;
  notice: Notice | null;
  notify(notice: Notice | null): void;
}

let noticeTimer: ReturnType<typeof setTimeout> | undefined;
const TABS = new Set<string>(SESSION_TABS);

export const useUi = create<UiState>((set, get) => ({
  view: "team",
  setView: (view) => set({ view }),
  browserOpen: false,
  // Abrir o navegador = a aba Navegador ao lado da conversa; fechar volta só para a conversa.
  setBrowserOpen: (open) => {
    if (open) get().setSessionTab("browser", true);
    else if (get().sessionTab === "browser") get().setSessionTab("chat", false);
  },
  sessionTab: "chat",
  sessionSplit: loadPref("malha.sessionSplit") === "1",
  setSessionTab: (sessionTab, split) => {
    const tab = TABS.has(sessionTab) ? sessionTab : "chat";
    const sessionSplit = split ?? get().sessionSplit;
    savePref("malha.sessionSplit", sessionSplit ? "1" : "0");
    set({ sessionTab: tab, sessionSplit, browserOpen: tab === "browser", view: "team" });
  },
  setSessionSplit: (sessionSplit) => {
    savePref("malha.sessionSplit", sessionSplit ? "1" : "0");
    set({ sessionSplit });
  },
  projectOpen: false,
  setProjectOpen: (projectOpen) => set({ projectOpen }),
  paletteOpen: false,
  settingsOpen: false,
  setSettings: (settingsOpen) => set({ settingsOpen }),
  githubSetupOpen: false,
  setGithubSetup: (githubSetupOpen) => set({ githubSetupOpen }),
  notice: null,
  notify: (notice) => {
    clearTimeout(noticeTimer);
    set({ notice });
    if (notice) noticeTimer = setTimeout(() => set({ notice: null }), 8000);
  },
}));
