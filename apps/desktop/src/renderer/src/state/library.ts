import { create } from "zustand";
import type { RecentPipeline } from "../../../shared/api";
import { bridge } from "../lib/bridge";

/** "Meus pipelines": os arquivos que o usuário abriu ou salvou, na ordem em que entraram. */
interface LibraryState {
  items: RecentPipeline[];
  load(): Promise<void>;
  forget(path: string): Promise<void>;
  /** Liga o pipeline salvo a um projeto (ou a nenhum). */
  assign(path: string, projectId: string | null): Promise<void>;
}

export const useLibrary = create<LibraryState>((set) => ({
  items: [],
  load: async () => {
    try {
      set({ items: await bridge.file.recent() });
    } catch {
      /* lista é conveniência: sem ela o app segue funcionando */
    }
  },
  forget: async (path) => set({ items: await bridge.file.forget(path) }),
  assign: async (path, projectId) => set({ items: await bridge.file.assign(path, projectId) }),
}));
