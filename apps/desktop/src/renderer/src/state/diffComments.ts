import { create } from "zustand";
import type { DiffComment } from "../lib/diffComments";

// Os comentários que você fez no diff de cada sessão e ainda não mandou ao time (só nesta janela do app).

interface DiffCommentsState {
  byConv: Record<string, DiffComment[]>;
  add(conversationId: string, c: Omit<DiffComment, "id">): void;
  remove(conversationId: string, id: string): void;
  clear(conversationId: string): void;
}

let seq = 0;

export const useDiffComments = create<DiffCommentsState>((set) => ({
  byConv: {},
  add: (conv, c) => set((s) => ({ byConv: { ...s.byConv, [conv]: [...(s.byConv[conv] ?? []), { ...c, id: `c${++seq}` }].slice(-100) } })),
  remove: (conv, id) => set((s) => ({ byConv: { ...s.byConv, [conv]: (s.byConv[conv] ?? []).filter((c) => c.id !== id) } })),
  clear: (conv) => set((s) => ({ byConv: { ...s.byConv, [conv]: [] } })),
}));
