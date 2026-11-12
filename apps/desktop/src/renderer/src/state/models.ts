import { create } from "zustand";
import type { ModelList } from "../../../shared/api";
import { bridge } from "../lib/bridge";

/** Modelos oferecidos pela fonte de IA configurada (perguntados uma vez; recarrega ao trocar de fonte). */
interface ModelsState {
  list: ModelList | null;
  loading: boolean;
  load(refresh?: boolean): Promise<void>;
}

let pending: Promise<void> | null = null;

export const useModels = create<ModelsState>((set) => ({
  list: null,
  loading: false,
  load: (refresh = false) => {
    if (pending && !refresh) return pending;
    set({ loading: true });
    pending = bridge.models
      .list(refresh)
      .then((list) => set({ list }))
      .catch(() => undefined)
      .finally(() => {
        set({ loading: false });
        pending = null;
      });
    return pending;
  },
}));
