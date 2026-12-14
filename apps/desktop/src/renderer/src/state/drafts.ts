import { create } from "zustand";
import type { RunDraft } from "../../../shared/api";
import { bridge } from "../lib/bridge";

// A resposta de cada agente aparecendo enquanto ele escreve. Passageira: some quando o passo completo chega (ele vira
// a mensagem de verdade) ou quando o agente termina.

interface DraftState {
  /** Por execução e agente: o que ele está escrevendo agora. */
  byRun: Record<string, Record<string, RunDraft>>;
}

export const useDrafts = create<DraftState>(() => ({ byRun: {} }));

const drop = (runId: string, nodeId?: string) =>
  useDrafts.setState((s) => {
    const run = s.byRun[runId];
    if (!run) return s;
    if (!nodeId) {
      const { [runId]: _gone, ...rest } = s.byRun;
      return { byRun: rest };
    }
    if (!run[nodeId]) return s;
    const { [nodeId]: _gone, ...others } = run;
    return { byRun: { ...s.byRun, [runId]: others } };
  });

bridge.run.onDraft((d) => useDrafts.setState((s) => ({ byRun: { ...s.byRun, [d.runId]: { ...s.byRun[d.runId], [d.nodeId]: d } } })));
bridge.run.onEvent((e) => {
  if (e.type === "run.finished") drop(e.runId);
  else if ((e.type === "node.progress" || e.type === "node.finished") && "nodeId" in e) drop(e.runId, e.nodeId);
});
