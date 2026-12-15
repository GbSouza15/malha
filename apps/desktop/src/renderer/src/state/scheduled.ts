import { create } from "zustand";
import type { ScheduledInput, ScheduledTask } from "../../../shared/api";
import { bridge } from "../lib/bridge";

// As tarefas agendadas (o main guarda e roda; aqui só a lista e os pedidos).

interface ScheduledState {
  list: ScheduledTask[];
  loaded: boolean;
  load(): Promise<void>;
  save(input: ScheduledInput): Promise<ScheduledTask>;
  remove(id: string): Promise<void>;
  runNow(id: string): Promise<string>;
}

export const useScheduled = create<ScheduledState>((set) => ({
  list: [],
  loaded: false,
  async load() {
    set({ list: await bridge.scheduled.list(), loaded: true });
  },
  async save(input) {
    const task = await bridge.scheduled.save(input);
    set((s) => ({ list: s.list.some((x) => x.id === task.id) ? s.list.map((x) => (x.id === task.id ? task : x)) : [...s.list, task] }));
    return task;
  },
  async remove(id) {
    await bridge.scheduled.remove(id);
    set((s) => ({ list: s.list.filter((x) => x.id !== id) }));
  },
  async runNow(id) {
    return (await bridge.scheduled.runNow(id)).runId;
  },
}));

let subscribed = false;
export function initScheduledListeners(): void {
  if (subscribed) return;
  subscribed = true;
  bridge.scheduled.onChanged((list) => useScheduled.setState({ list, loaded: true }));
}
