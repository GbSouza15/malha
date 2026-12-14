import { create } from "zustand";
import { loadPref, savePref } from "../lib/prefs";

// O arranjo da janela: quais painéis aparecem, de que tamanho e de que lado fica a conversa. Arrastar as divisórias
// muda os tamanhos; o botão Layout da barra de título liga e desliga os painéis e escolhe um arranjo pronto.
// Tudo fica salvo neste computador.

export type LayoutPreset = "balanced" | "chat" | "code";

export interface LayoutSizes {
  sideW: number;
  chatW: number;
  fioH: number;
}

interface LayoutState extends LayoutSizes {
  showSide: boolean;
  showChat: boolean;
  showFio: boolean;
  chatRight: boolean;
  /** O que o painel de baixo mostra: o fio do time ou o terminal (e o app do projeto). */
  bottom: "fio" | "terminal";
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
  fioH: [96, 420],
};

export const PRESETS: Record<LayoutPreset, Partial<LayoutState>> = {
  balanced: { showSide: true, showChat: true, showFio: true, sideW: 248, chatW: 420, fioH: 150, chatRight: false },
  chat: { showSide: true, showChat: true, showFio: false, sideW: 248, chatW: 640, chatRight: false },
  // O código no centro, grande; a conversa estreita à direita.
  code: { showSide: false, showChat: true, showFio: true, chatW: 340, fioH: 150, chatRight: true },
};

const KEY = "malha.layout";
const SAVED = ["sideW", "chatW", "fioH", "showSide", "showChat", "showFio", "chatRight", "bottom", "preset"] as const;

export const clamp = (key: keyof LayoutSizes, v: number): number => Math.round(Math.max(LIMITS[key][0], Math.min(LIMITS[key][1], v)));

function load(): Partial<LayoutState> {
  try {
    const raw = JSON.parse(loadPref(KEY, "{}")) as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of SAVED) {
      const v = raw[k];
      if (k === "sideW" || k === "chatW" || k === "fioH") {
        if (typeof v === "number" && Number.isFinite(v)) out[k] = clamp(k, v);
      } else if (k === "preset") {
        if (v === null || v === "balanced" || v === "chat" || v === "code") out[k] = v;
      } else if (k === "bottom") {
        if (v === "fio" || v === "terminal") out[k] = v;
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
  fioH: 150,
  showSide: true,
  showChat: true,
  showFio: true,
  chatRight: false,
  bottom: "fio",
  preset: "balanced",
  menuOpen: false,
  dragging: false,
  ...load(),
  set: (patch) => {
    const touchesArrangement = SAVED.some((k) => k !== "preset" && k !== "bottom" && k in patch);
    set({ ...patch, ...(touchesArrangement && !("preset" in patch) ? { preset: null } : {}) });
    if (SAVED.some((k) => k in patch)) save(get());
  },
  setSize: (key, value) => get().set({ [key]: clamp(key, value) } as Partial<LayoutState>),
  apply: (preset) => {
    set({ ...PRESETS[preset], preset });
    save(get());
  },
}));
