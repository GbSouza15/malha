import { create } from "zustand";
import type { CliAgentId, CliAgentInfo, PtyInfo } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { useUi } from "./ui";

// Os terminais de verdade abertos em cada projeto (o shell e os agentes de linha de comando). A saída em si não
// passa por aqui: cada tela de terminal escuta a sua.

interface PtyState {
  byId: Record<string, PtyInfo>;
  agents: CliAgentInfo[] | null;
  /** O terminal aberto na tela, por projeto. */
  selected: Record<string, string>;
  load(projectId: string): Promise<void>;
  loadAgents(): Promise<void>;
  create(projectId: string, agent: CliAgentId | null, worktree: boolean, size: { cols: number; rows: number }): Promise<PtyInfo | null>;
  select(projectId: string, id: string): void;
}

const fail = (err: unknown) => useUi.getState().notify({ kind: "error", text: errorText(err) });

let wired = false;

export const usePty = create<PtyState>((set, get) => {
  const wire = () => {
    if (wired) return;
    wired = true;
    bridge.pty.onState((p) => set((s) => ({ byId: { ...s.byId, [p.id]: p } })));
    bridge.pty.onRemoved((id) =>
      set((s) => {
        const { [id]: _, ...rest } = s.byId;
        return { byId: rest };
      }),
    );
  };
  return {
    byId: {},
    agents: null,
    selected: {},
    async load(projectId) {
      wire();
      try {
        const list = await bridge.pty.list(projectId);
        set((s) => ({ byId: { ...Object.fromEntries(Object.entries(s.byId).filter(([, p]) => p.projectId !== projectId)), ...Object.fromEntries(list.map((p) => [p.id, p])) } }));
      } catch (err) {
        fail(err);
      }
    },
    async loadAgents() {
      if (get().agents) return;
      try {
        set({ agents: await bridge.pty.agents() });
      } catch {
        set({ agents: [] });
      }
    },
    async create(projectId, agent, worktree, size) {
      wire();
      try {
        const p = await bridge.pty.create({ projectId, agent, worktree, ...size });
        set((s) => ({ byId: { ...s.byId, [p.id]: p }, selected: { ...s.selected, [projectId]: p.id } }));
        return p;
      } catch (err) {
        fail(err);
        return null;
      }
    },
    select: (projectId, id) => set((s) => ({ selected: { ...s.selected, [projectId]: id } })),
  };
});
