import { create } from "zustand";
import type { RunEvent } from "@malha/engine/types";
import type { ActiveRunInfo } from "../../../shared/api";
import { bridge } from "../lib/bridge";

// O que está rodando agora (várias execuções ao mesmo tempo) e o que terminou há pouco, para o painel de Atividades.
// A lista vem do processo principal; o andamento de cada uma, dos eventos de todas as runs.

export interface ActivityProgress {
  /** Etapas trabalhando agora. */
  working: string[];
  /** Etapas concluídas. */
  done: number;
  /** A última coisa que alguma etapa disse ou fez. */
  line: string | null;
  costUsd: number;
}

export interface FinishedActivity extends ActiveRunInfo {
  status: string;
  finishedAt: string;
  costUsd: number;
}

interface ActivitiesState {
  list: ActiveRunInfo[];
  progress: Record<string, ActivityProgress>;
  /** As que terminaram nesta sessão (as mais novas primeiro, até 8). */
  finished: FinishedActivity[];
  /** O painel está aberto? */
  open: boolean;
  setOpen(open: boolean): void;
  load(): Promise<void>;
  dismiss(runId: string): void;
}

const empty: ActivityProgress = { working: [], done: 0, line: null, costUsd: 0 };
const FINISHED_MAX = 8;

export const useActivities = create<ActivitiesState>((set, get) => ({
  list: [],
  progress: {},
  finished: [],
  open: false,
  setOpen: (open) => set({ open }),
  async load() {
    try {
      set({ list: await bridge.run.active() });
    } catch {
      /* sem lista, o painel fica vazio */
    }
  },
  dismiss: (runId) => set({ finished: get().finished.filter((f) => f.runId !== runId) }),
}));

const short = (text: string) => {
  const line = text.split("\n").map((l) => l.trim()).filter(Boolean).pop() ?? "";
  return line.length > 140 ? `${line.slice(0, 139)}…` : line;
};

function onEvent(e: RunEvent): void {
  const s = useActivities.getState();
  const p = s.progress[e.runId] ?? empty;
  let next: ActivityProgress | null = null;
  switch (e.type) {
    case "node.started":
      next = { ...p, working: [...p.working.filter((n) => n !== e.nodeId), e.nodeId] };
      break;
    case "node.progress":
      next = { ...p, line: short(e.text) || p.line };
      break;
    case "node.finished":
      next = { ...p, working: p.working.filter((n) => n !== e.nodeId), done: p.done + 1, costUsd: p.costUsd + e.costUsd };
      break;
    case "node.failed":
      next = { ...p, working: p.working.filter((n) => n !== e.nodeId), line: short(e.error) };
      break;
    case "run.finished": {
      const info = s.list.find((r) => r.runId === e.runId);
      const { [e.runId]: _gone, ...progress } = s.progress;
      useActivities.setState({
        progress,
        finished: info ? [{ ...info, status: e.status, finishedAt: e.ts, costUsd: e.costUsd }, ...s.finished.filter((f) => f.runId !== e.runId)].slice(0, FINISHED_MAX) : s.finished,
      });
      return;
    }
  }
  if (next) useActivities.setState({ progress: { ...s.progress, [e.runId]: next } });
}

let subscribed = false;
export function initActivities(): void {
  if (subscribed) return;
  subscribed = true;
  bridge.run.onActiveChanged((list) => useActivities.setState({ list }));
  bridge.run.onEvent(onEvent);
  void useActivities.getState().load();
}
