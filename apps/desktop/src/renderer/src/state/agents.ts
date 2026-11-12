import { create } from "zustand";
import type { AgentProfile } from "@malha/conversation";
import type { AgentInput } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { useUi } from "./ui";

const errorText = (err: unknown) => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(err));

interface AgentsState {
  agents: AgentProfile[];
  loaded: boolean;
  /** O agente aberto; null = criar um novo. */
  selectedId: string | null;
  /** Mostra o formulário do agente aberto em vez da conversa. */
  editing: boolean;
  load(): Promise<void>;
  select(id: string | null): void;
  setEditing(editing: boolean): void;
  save(input: AgentInput): Promise<boolean>;
  remove(id: string): Promise<void>;
}

export const useAgents = create<AgentsState>((set, get) => ({
  agents: [],
  loaded: false,
  selectedId: null,
  editing: false,
  async load() {
    const agents = await bridge.agents.list();
    set((s) => ({ agents, loaded: true, selectedId: s.loaded ? s.selectedId : (agents[0]?.id ?? null) }));
  },
  select: (selectedId) => set({ selectedId, editing: false }),
  setEditing: (editing) => set({ editing }),
  async save(input) {
    try {
      const saved = await bridge.agents.save(input);
      set((s) => ({
        agents: s.agents.some((a) => a.id === saved.id) ? s.agents.map((a) => (a.id === saved.id ? saved : a)) : [saved, ...s.agents],
        selectedId: saved.id,
        editing: false,
      }));
      return true;
    } catch (err) {
      useUi.getState().notify({ kind: "error", text: errorText(err) });
      return false;
    }
  },
  async remove(id) {
    try {
      await bridge.agents.remove(id);
      const agents = get().agents.filter((a) => a.id !== id);
      set({ agents, selectedId: agents[0]?.id ?? null, editing: false });
    } catch (err) {
      useUi.getState().notify({ kind: "error", text: errorText(err) });
    }
  },
}));
