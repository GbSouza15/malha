import { create } from "zustand";
import { useLayout } from "./layout";

export type Notice = { kind: "error" | "info"; text: string };
/** As telas do app: o Início (a abertura), as sessões (o trabalho), os agentes e a Segurança (SonarQube e ZAP). */
export type AppView = "home" | "team" | "agents" | "security" | "talk" | "scheduled";
/** O que a tela Segurança mostra: uma das ferramentas, e o projeto escolhido no ZAP. */
/** "project": o que um projeto tem para o agente e o ZAP (endereço, usuários de teste, “Nunca atacar”). */
export type SecurityPane = "how" | "sonar" | "agent" | "project";
/** Um pedido feito no Início: vira a primeira mensagem de uma sessão nova assim que o projeto abrir. */
export interface PendingAsk {
  projectId: string;
  text: string;
}
/** As abas de uma sessão: a conversa fica num painel próprio; as outras são as abas da mesa de trabalho. */
export type SessionTab = "chat" | "code" | "editor" | "terminal" | "browser" | "security" | "traffic" | "team";
export type WorkTab = Exclude<SessionTab, "chat">;
export const SESSION_TABS: SessionTab[] = ["chat", "code", "editor", "terminal", "browser", "security", "traffic", "team"];
// O terminal não é uma aba da mesa: fica no painel de baixo (pedir "terminal" abre lá).
export const WORK_TABS: WorkTab[] = ["code", "editor", "browser", "security", "traffic", "team"];

interface UiState {
  view: AppView;
  setView(view: AppView): void;
  securityPane: SecurityPane;
  /** O projeto aberto no painel do ZAP (null: o projeto atual). */
  securityProjectId: string | null;
  openSecurity(pane: SecurityPane, projectId?: string | null): void;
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
  securityPane: "sonar",
  securityProjectId: null,
  openSecurity: (securityPane, projectId) =>
    set((s) => ({ view: "security", securityPane, securityProjectId: projectId === undefined ? s.securityProjectId : projectId })),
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
    if (tab === "terminal") {
      useLayout.getState().set({ showFio: true, bottom: "terminal" });
      return set({ view: "team", ...(get().sessionTab === "terminal" ? { sessionTab: "code" as const } : {}) });
    }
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
