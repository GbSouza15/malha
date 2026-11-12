import { create } from "zustand";
import type { MergeState } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { t } from "../lib/i18n";
import { useReview } from "./review";
import { onRunFinished, useRun } from "./run";
import { useUi } from "./ui";

// O merge aberto: acontece numa cópia temporária e só chega à sua branch ao concluir. Os conflitos são resolvidos
// arquivo a arquivo (bloco a bloco na tela) ou por um agente, que você aprova depois.

interface MergeStore {
  state: MergeState | null;
  busy: boolean;
  error: string | null;
  agentRunId: string | null;
  /** O último merge concluído, para desfazer. */
  last: { undoId: string; message: string } | null;
  start(args: { repo: string; target: string; source: string } | { runId: string }): Promise<void>;
  refresh(): Promise<void>;
  resolve(path: string, choice: { content: string } | { take: "ours" | "theirs" }): Promise<void>;
  agent(): Promise<void>;
  finish(): Promise<void>;
  abort(): Promise<void>;
  undo(): Promise<void>;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(err));

export const useMerge = create<MergeStore>((set, get) => {
  const guard = async (fn: () => Promise<void>) => {
    set({ busy: true, error: null });
    try {
      await fn();
    } catch (err) {
      set({ error: errorText(err) });
    } finally {
      set({ busy: false });
    }
  };
  return {
    state: null,
    busy: false,
    error: null,
    agentRunId: null,
    last: null,

    start: (args) => guard(async () => set({ state: await bridge.merge.start(args), last: null })),
    refresh: () =>
      guard(async () => {
        const s = get().state;
        if (s) set({ state: await bridge.merge.state(s.id) });
      }),
    resolve: (path, choice) =>
      guard(async () => {
        const s = get().state;
        if (s) set({ state: await bridge.merge.resolve(s.id, path, choice) });
      }),
    agent: () =>
      guard(async () => {
        const s = get().state;
        if (!s) return;
        const run = useRun.getState();
        run.expect();
        try {
          const { runId } = await bridge.merge.agent(s.id);
          run.adopt(runId);
          set({ agentRunId: runId });
        } catch (err) {
          run.giveUp();
          throw err;
        }
      }),
    finish: () =>
      guard(async () => {
        const s = get().state;
        if (!s) return;
        const res = await bridge.merge.finish(s.id);
        set({ state: null, last: { undoId: res.undoId, message: res.message } });
        useUi.getState().notify({ kind: "info", text: res.message });
        // Se era o integrar de uma run, ela sai da lista de revisão
        void useReview.getState().loadRuns();
        if (s.runId && useReview.getState().data?.source.kind === "run") useReview.setState({ data: null });
      }),
    abort: () =>
      guard(async () => {
        const s = get().state;
        if (s) await bridge.merge.abort(s.id);
        set({ state: null });
      }),
    undo: () =>
      guard(async () => {
        const l = get().last;
        if (!l) return;
        const res = await bridge.merge.undo(l.undoId);
        set({ last: null });
        useUi.getState().notify({ kind: "info", text: res.message || t("Merge desfeito.") });
      }),
  };
});

// Quando o agente termina (mesmo se outra execução estiver na tela), a tela mostra o que ele fez (para você aprovar)
useMerge.subscribe((s, prev) => {
  const id = s.agentRunId;
  if (!id || id === prev.agentRunId) return;
  onRunFinished(id, () => {
    if (useMerge.getState().agentRunId !== id) return;
    useMerge.setState({ agentRunId: null });
    void useMerge.getState().refresh();
  });
});
