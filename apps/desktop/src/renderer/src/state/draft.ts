import { create } from "zustand";
import type { FileRef } from "@malha/engine/types";

// Algo que outra parte da tela manda para o campo da Conversa (ex.: o elemento escolhido no modo design do
// navegador). O campo acrescenta ao que você já escreveu e anexa os arquivos; nada é enviado sozinho.

export interface Draft {
  text: string;
  files: FileRef[];
}

interface DraftState {
  draft: Draft | null;
  put(d: Draft): void;
  take(): Draft | null;
}

export const useDraft = create<DraftState>((set, get) => ({
  draft: null,
  put: (draft) => set({ draft }),
  take: () => {
    const d = get().draft;
    if (d) set({ draft: null });
    return d;
  },
}));
