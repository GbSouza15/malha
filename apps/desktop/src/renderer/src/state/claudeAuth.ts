import { create } from "zustand";
import type { ClaudeAuthState } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { useSettings } from "./settings";

// O login do Claude Code: confere ao abrir e quando a janela volta ao foco (no máximo a cada 5 min, custa ~1 s e
// nenhum token). Expirado, aparece um aviso com "Entrar de novo".

const EVERY_MS = 5 * 60_000;

interface ClaudeAuthStore {
  state: ClaudeAuthState | null;
  /** O aviso foi fechado nesta sessão (volta se uma etapa falhar pelo login). */
  dismissed: boolean;
  dialogOpen: boolean;
  checkedAt: number;
  check(force?: boolean): Promise<ClaudeAuthState | null>;
  openDialog(open: boolean): void;
  dismiss(): void;
  /** Uma etapa falhou pelo login: confere de novo e mostra o aviso. */
  loginFailed(): void;
  init(): () => void;
}

/** Só vale quando as etapas rodam com o login do Claude Code (não com a chave de API). */
const usesLogin = () => useSettings.getState().settings?.provider === "claude-code";

export const useClaudeAuth = create<ClaudeAuthStore>((set, get) => ({
  state: null,
  dismissed: false,
  dialogOpen: false,
  checkedAt: 0,
  async check(force = false) {
    if (!usesLogin()) return null;
    if (!force && Date.now() - get().checkedAt < EVERY_MS) return get().state;
    set({ checkedAt: Date.now() });
    const state = await bridge.claudeAuth.state().catch(() => null);
    if (state) set({ state });
    return state;
  },
  openDialog: (dialogOpen) => set({ dialogOpen }),
  dismiss: () => set({ dismissed: true }),
  loginFailed() {
    set({ dismissed: false });
    void get().check(true);
  },
  init() {
    // As configurações chegam depois do primeiro render: confere assim que souber o modo
    const off = useSettings.subscribe((s, prev) => {
      if (s.settings?.provider !== prev.settings?.provider) void get().check(true);
    });
    void get().check(true);
    const onFocus = () => void get().check();
    window.addEventListener("focus", onFocus);
    return () => {
      off();
      window.removeEventListener("focus", onFocus);
    };
  },
}));

/** Instalado e sem login (quando dá para afirmar). */
export const needsLogin = (s: ClaudeAuthState | null) => !!s && s.installed && !s.loggedIn && !s.unknown;
