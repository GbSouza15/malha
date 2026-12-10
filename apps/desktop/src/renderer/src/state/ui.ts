import { create } from "zustand";
import { useLayout } from "./layout";

export type Notice = { kind: "error" | "info"; text: string };
/** As telas do app: o Início (a abertura), as sessões (o trabalho) e os agentes. */
export type AppView = "home" | "team" | "agents";
/** Um pedido feito no Início: vira a primeira mensagem de uma sessão nova assim que o projeto abrir. */
export interface PendingAsk {
  projectId: string;
  text: string;
}
/** As abas de uma sessão: a conversa fica num painel próprio; as outras são as abas da mesa de trabalho. */
export type SessionTab = "chat" | "code" | "editor" | "terminal" | "browser" | "security";
export type WorkTab = Exclude<SessionTab, "chat">;
export const SESSION_TABS: SessionTab[] = ["chat", "code", "editor", "terminal", "browser", "security"];
export const WORK_TABS: WorkTab[] = ["code", "editor", "terminal", "browser", "security"];

interface UiState {
  view: AppView;
  setView(view: AppView): void;
  pendingAsk: PendingAsk | null;
  setPendingAsk(ask: PendingAsk | null): void;
  /** Pega (e limpa) o pedido do Início para este projeto, se houver. */
  takeAsk(projectId: string): PendingAsk | null;
  /** O navegador embutido aberto ao lado da conversa (é a aba Navegador da sessão). */
  browserOpen: boolean;
  setBrowserOpen(open: boolean): void;
  /** A aba aberta na mesa de trabalho. Pedir "chat" só garante que o painel da conversa apareça; `withChat`
   *  também mostra a conversa junto. */
  sessionTab: WorkTab;
  setSessionTab(tab: SessionTab, withChat?: boolean): void;
  /** As configurações do projeto aberto (time, regras, conferências). */
  projectOpen: boolean;
  setProjectOpen(open: boolean): void;
  /** A paleta de comandos (Ctrl+K). */
  paletteOpen: boolean;
  settingsOpen: boolean;
  setSettings(open: boolean): void;
  /** O assistente para conectar o SonarQube local (Docker). */
  sonarSetupOpen: boolean;
  setSonarSetup(open: boolean): void;
  githubSetupOpen: boolean;
  setGithubSetup(open: boolean): void;
  /** O "O que revisar?" (escolher um PR ou uma branch para o Revisor). */
  reviewPickOpen: boolean;
  setReviewPick(open: boolean): void;
  notice: Notice | null;
  notify(notice: Notice | null): void;
}

let noticeTimer: ReturnType<typeof setTimeout> | undefined;
const WORK = new Set<string>(WORK_TABS);

export const useUi = create<UiState>((set, get) => ({
  view: "home",
  setView: (view) => set({ view }),
  pendingAsk: null,
  setPendingAsk: (pendingAsk) => set({ pendingAsk }),
  takeAsk: (projectId) => {
    const ask = get().pendingAsk;
    if (!ask || ask.projectId !== projectId) return null;
    set({ pendingAsk: null });
    return ask;
  },
  browserOpen: false,
  // Abrir o navegador = a aba Navegador na mesa de trabalho; fechar volta para o Código.
  setBrowserOpen: (open) => {
    if (open) get().setSessionTab("browser");
    else if (get().sessionTab === "browser") get().setSessionTab("code");
  },
  sessionTab: "code",
  setSessionTab: (tab, withChat) => {
    if (tab === "chat" || withChat) {
      const layout = useLayout.getState();
      if (!layout.showChat) layout.set({ showChat: true });
    }
    if (tab === "chat") return set({ view: "team" });
    const sessionTab = WORK.has(tab) ? tab : "code";
    set({ sessionTab, browserOpen: sessionTab === "browser", view: "team" });
  },
  projectOpen: false,
  setProjectOpen: (projectOpen) => set({ projectOpen }),
  paletteOpen: false,
  settingsOpen: false,
  setSettings: (settingsOpen) => set({ settingsOpen }),
  sonarSetupOpen: false,
  setSonarSetup: (sonarSetupOpen) => set({ sonarSetupOpen }),
  githubSetupOpen: false,
  setGithubSetup: (githubSetupOpen) => set({ githubSetupOpen }),
  reviewPickOpen: false,
  setReviewPick: (reviewPickOpen) => set({ reviewPickOpen }),
  notice: null,
  notify: (notice) => {
    clearTimeout(noticeTimer);
    set({ notice });
    if (notice) noticeTimer = setTimeout(() => set({ notice: null }), 8000);
  },
}));
