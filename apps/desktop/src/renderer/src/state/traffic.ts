import { create } from "zustand";
import type { FuzzProgress, TrafficEntry } from "../../../shared/traffic";
import { bridge } from "../lib/bridge";

// A aba Tráfego: a lista do que o Navegador pediu ao app (vem do processo principal) e o Fuzz em curso.

interface TrafficStore {
  recording: boolean;
  entries: TrafficEntry[];
  fuzz: FuzzProgress | null;
  loaded: boolean;
  load(): Promise<void>;
  record(on: boolean): Promise<void>;
  clear(): Promise<void>;
  setFuzz(p: FuzzProgress | null): void;
}

export const useTraffic = create<TrafficStore>((set, get) => {
  bridge.traffic.onState((s) => set({ recording: s.recording, entries: s.entries }));
  bridge.traffic.onFuzz((p) => {
    const cur = get().fuzz;
    if (!cur || cur.runId === p.runId) set({ fuzz: p });
  });
  return {
    recording: false,
    entries: [],
    fuzz: null,
    loaded: false,
    load: async () => {
      const s = await bridge.traffic.state();
      set({ recording: s.recording, entries: s.entries, loaded: true });
    },
    record: async (on) => {
      const s = await bridge.traffic.record(on);
      set({ recording: s.recording, entries: s.entries });
    },
    clear: async () => {
      const s = await bridge.traffic.clear();
      set({ entries: s.entries });
    },
    setFuzz: (fuzz) => set({ fuzz }),
  };
});
