import { create } from "zustand";
import type { ProcInfo } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { useUi } from "./ui";

// O app do projeto rodando e os comandos do terminal da Conversa (a saída chega por eventos do processo principal).

const KEEP = 1_000;

interface ConsoleState {
  procs: Record<string, ProcInfo>;
  load(projectId: string): Promise<void>;
  startApp(projectId: string): Promise<ProcInfo | null>;
  run(projectId: string, command: string): Promise<ProcInfo | null>;
  stop(id: string): Promise<void>;
}

const fail = (err: unknown) => useUi.getState().notify({ kind: "error", text: errorText(err) });

export const useConsole = create<ConsoleState>((set, get) => ({
  procs: {},
  async load(projectId) {
    try {
      const list = await bridge.console.list(projectId);
      set((s) => ({ procs: { ...Object.fromEntries(Object.entries(s.procs).filter(([, p]) => p.projectId !== projectId)), ...Object.fromEntries(list.map((p) => [p.id, p])) } }));
    } catch (err) {
      fail(err);
    }
  },
  async startApp(projectId) {
    try {
      const p = await bridge.console.startApp(projectId);
      set((s) => ({ procs: { ...s.procs, [p.id]: p } }));
      return p;
    } catch (err) {
      fail(err);
      return null;
    }
  },
  async run(projectId, command) {
    try {
      const p = await bridge.console.run(projectId, command);
      set((s) => ({ procs: { ...s.procs, [p.id]: p } }));
      return p;
    } catch (err) {
      fail(err);
      return null;
    }
  },
  async stop(id) {
    // Parar um que já tinha terminado tira ele da lista; um rodando continua nela, com o código de saída.
    const finished = get().procs[id]?.running === false;
    await bridge.console.stop(id).catch(fail);
    if (!finished) return;
    set((s) => {
      const { [id]: _, ...rest } = s.procs;
      return { procs: rest };
    });
  },
}));

let subscribed = false;
export function initConsoleListeners(): void {
  if (subscribed) return;
  subscribed = true;
  bridge.console.onOutput((e) =>
    useConsole.setState((s) => {
      const p = s.procs[e.id];
      if (!p) return {};
      const lines = [...p.lines, ...e.lines].slice(-KEEP);
      return { procs: { ...s.procs, [e.id]: { ...p, lines, url: e.url ?? p.url } } };
    }),
  );
  bridge.console.onExit((e) =>
    useConsole.setState((s) => {
      const p = s.procs[e.id];
      return p ? { procs: { ...s.procs, [e.id]: { ...p, running: false, exitCode: e.exitCode } } } : {};
    }),
  );
}
