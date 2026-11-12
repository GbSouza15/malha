import { create } from "zustand";
import type { TriggerStatus } from "../../../shared/triggers";
import { bridge } from "../lib/bridge";
import { t } from "../lib/i18n";
import { useRun } from "./run";
import { useUi } from "./ui";

const errorText = (err: unknown) => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(err));
const fail = (err: unknown) => useUi.getState().notify({ kind: "error", text: errorText(err) });

interface TriggersState {
  list: TriggerStatus[];
  load(): Promise<void>;
  activate(graph: unknown, nodeId: string): Promise<boolean>;
  setEnabled(id: string, enabled: boolean): Promise<void>;
  remove(id: string): Promise<void>;
  runNow(id: string): Promise<void>;
}

export const useTriggers = create<TriggersState>((set) => ({
  list: [],
  async load() {
    set({ list: await bridge.triggers.list() });
  },
  async activate(graph, nodeId) {
    try {
      set({ list: await bridge.triggers.activate(graph, nodeId) });
      return true;
    } catch (err) {
      fail(err);
      return false;
    }
  },
  async setEnabled(id, enabled) {
    try {
      set({ list: await bridge.triggers.setEnabled(id, enabled) });
    } catch (err) {
      fail(err);
    }
  },
  async remove(id) {
    try {
      set({ list: await bridge.triggers.remove(id) });
    } catch (err) {
      fail(err);
    }
  },
  async runNow(id) {
    try {
      await bridge.triggers.runNow(id);
    } catch (err) {
      fail(err);
    }
  },
}));

let subscribed = false;
export function initTriggerListeners(): void {
  if (subscribed) return;
  subscribed = true;
  void useTriggers.getState().load();
  bridge.triggers.onChange((list) => useTriggers.setState({ list }));
  bridge.triggers.onFired(({ name, runId }) => {
    // A tela passa a acompanhar a execução, inclusive os pedidos de permissão dela.
    const run = useRun.getState();
    if (run.status !== "running") {
      run.expect();
      run.adopt(runId);
    }
    useUi.getState().notify({ kind: "info", text: t("O gatilho \"{name}\" disparou uma execução.", { name }) });
  });
}
