import { create } from "zustand";
import { loadPref, savePref } from "../lib/prefs";

// O arranjo da janela: quais painéis aparecem, de que tamanho e de que lado fica a conversa. Arrastar as divisórias
// muda os tamanhos; o botão Layout da barra de título liga e desliga os painéis e escolhe um arranjo pronto.
// Tudo fica salvo neste computador.

export type LayoutPreset = "balanced" | "chat" | "code";

export interface LayoutSizes {
  sideW: number;
  chatW: number;
  termH: number;
}

interface LayoutState extends LayoutSizes {
  showSide: boolean;
  showChat: boolean;
  /** O painel de baixo: o terminal (e o app do projeto rodando). */
  showTerm: boolean;
  chatRight: boolean;
  preset: LayoutPreset | null;
  /** O painel do botão Layout aberto. */
  menuOpen: boolean;
  /** Uma divisória sendo arrastada (o navegador embutido se esconde enquanto isso, para não roubar o mouse). */
  dragging: boolean;
  set(patch: Partial<Omit<LayoutState, "set" | "apply" | "setSize">>): void;
  setSize(key: keyof LayoutSizes, value: number): void;
  apply(preset: LayoutPreset): void;
}

export const LIMITS: Record<keyof LayoutSizes, [number, number]> = {
  sideW: [180, 380],
  chatW: [300, 760],
  termH: [180, 560],
};

export const PRESETS: Record<LayoutPreset, Partial<LayoutState>> = {
  balanced: { showSide: true, showChat: true, showTerm: false, sideW: 248, chatW: 420, chatRight: false },
  chat: { showSide: true, showChat: true, showTerm: false, sideW: 248, chatW: 640, chatRight: false },
  // O código no centro, grande; a conversa estreita à direita.
  code: { showSide: false, showChat: true, showTerm: true, chatW: 340, chatRight: true },
};

const KEY = "malha.layout";
const SAVED = ["sideW", "chatW", "termH", "showSide", "showChat", "showTerm", "chatRight", "preset"] as const;

export const clamp = (key: keyof LayoutSizes, v: number): number => Math.round(Math.max(LIMITS[key][0], Math.min(LIMITS[key][1], v)));

function load(): Partial<LayoutState> {
  try {
    const raw = JSON.parse(loadPref(KEY, "{}")) as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of SAVED) {
      const v = raw[k];
      if (k === "sideW" || k === "chatW" || k === "termH") {
        if (typeof v === "number" && Number.isFinite(v)) out[k] = clamp(k, v);
      } else if (k === "preset") {
        if (v === null || v === "balanced" || v === "chat" || v === "code") out[k] = v;
      } else if (typeof v === "boolean") out[k] = v;
    }
    return out as Partial<LayoutState>;
  } catch {
    return {};
  }
}

function save(s: LayoutState): void {
  savePref(KEY, JSON.stringify(Object.fromEntries(SAVED.map((k) => [k, s[k]]))));
}

export const useLayout = create<LayoutState>((set, get) => ({
  sideW: 248,
  chatW: 420,
  termH: 320,
  showSide: true,
  showChat: true,
  showTerm: false,
  chatRight: false,
  preset: "balanced",
  menuOpen: false,
  dragging: false,
  ...load(),
  set: (patch) => {
    const touchesArrangement = SAVED.some((k) => k !== "preset" && k in patch);
    set({ ...patch, ...(touchesArrangement && !("preset" in patch) ? { preset: null } : {}) });
    if (SAVED.some((k) => k in patch)) save(get());
  },
  setSize: (key, value) => get().set({ [key]: clamp(key, value) } as Partial<LayoutState>),
  apply: (preset) => {
    set({ ...PRESETS[preset], preset });
    save(get());
  },
}));
