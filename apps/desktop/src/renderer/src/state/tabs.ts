import { create } from "zustand";
import { loadPref, savePref } from "../lib/prefs";

// As sessões abertas em abas na barra de título. Abrir uma sessão põe a aba dela no fim; fechar a aba não encerra a
// sessão (ela continua na lista à esquerda). Fica salvo neste computador.

export interface SessionTabRef {
  projectId: string;
  id: string;
}

interface TabsState {
  list: SessionTabRef[];
  /** Garante a aba da sessão (no fim, se ainda não estava aberta). */
  open(ref: SessionTabRef): void;
  /** Fecha a aba e diz qual abrir no lugar, se ela era a aberta: a da direita, senão a da esquerda. */
  close(ref: SessionTabRef): SessionTabRef | null;
  /** Tira as abas de sessões que não existem mais. */
  drop(gone: (ref: SessionTabRef) => boolean): void;
}

const KEY = "malha.tabs";
const MAX = 12;

function load(): SessionTabRef[] {
  try {
    const raw = JSON.parse(loadPref(KEY, "[]")) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter((r): r is SessionTabRef => !!r && typeof r.projectId === "string" && typeof r.id === "string").slice(-MAX);
  } catch {
    return [];
  }
}

const same = (a: SessionTabRef, b: SessionTabRef) => a.projectId === b.projectId && a.id === b.id;

export const useTabs = create<TabsState>((set, get) => {
  const save = (list: SessionTabRef[]) => {
    set({ list });
    savePref(KEY, JSON.stringify(list));
  };
  return {
    list: load(),
    open: (ref) => {
      const list = get().list;
      if (list.some((r) => same(r, ref))) return;
      save([...list, ref].slice(-MAX));
    },
    close: (ref) => {
      const list = get().list;
      const i = list.findIndex((r) => same(r, ref));
      if (i < 0) return null;
      const next = list.filter((_, j) => j !== i);
      save(next);
      return next[i] ?? next[i - 1] ?? null;
    },
    drop: (gone) => {
      const list = get().list;
      const next = list.filter((r) => !gone(r));
      if (next.length !== list.length) save(next);
    },
  };
});
