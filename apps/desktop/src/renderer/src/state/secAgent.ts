import { create } from "zustand";
import type { SecPrepEvent, SecToolsState } from "../../../shared/api";
import type { SecMode, SecTest } from "../../../shared/secAgent";
import { bridge } from "../lib/bridge";
import { errorText } from "../lib/errors";

// O agente de segurança na tela: as ferramentas (e a preparação), e os testes de cada projeto (o que roda chega ao vivo).

type StepState = "wait" | "run" | "ok";

interface SecAgentState {
  tools: SecToolsState | null;
  prep: { busy: boolean; zap: StepState; tools: StepState; line: string; error: string | null };
  /** Por projeto: o teste em andamento (se houver) e os guardados, o mais novo antes. */
  tests: Record<string, SecTest[]>;
  error: Record<string, string | undefined>;
  loadTools(): Promise<void>;
  prepare(force?: boolean): Promise<void>;
  cancelPrepare(): Promise<void>;
  remove(): Promise<void>;
  load(projectId: string): Promise<void>;
  start(projectId: string, conversationId: string | null, url: string, mode: SecMode): Promise<void>;
  cancel(projectId: string): Promise<void>;
  answer(projectId: string, askId: string, ok: boolean): Promise<void>;
  recheck(projectId: string, testId: string, findingId: string): Promise<void>;
}

const upsert = (list: SecTest[], t: SecTest) => [t, ...list.filter((x) => x.id !== t.id)].sort((a, b) => b.startedAt.localeCompare(a.startedAt));

export const isLive = (t: SecTest | undefined) => !!t && (t.status === "preparing" || t.status === "running" || t.status === "waiting");

export const useSecAgent = create<SecAgentState>((set, get) => {
  bridge.secAgent.onUpdate((t) => set((s) => ({ tests: { ...s.tests, [t.projectId]: upsert(s.tests[t.projectId] ?? [], t) } })));
  bridge.secAgent.onPrep((e: SecPrepEvent) =>
    set((s) => ({
      prep: {
        ...s.prep,
        ...(e.step ? { [e.step]: e.state === "ok" ? "ok" : "run" } : {}),
        ...(e.line ? { line: e.line } : {}),
      },
    })),
  );
  return {
    tools: null,
    prep: { busy: false, zap: "wait", tools: "wait", line: "", error: null },
    tests: {},
    error: {},
    loadTools: async () => {
      try {
        set({ tools: await bridge.secAgent.tools() });
      } catch {
        set({ tools: { docker: "missing", zap: null, tools: null } });
      }
    },
    prepare: async (force) => {
      if (get().prep.busy) return;
      const t = get().tools;
      set({ prep: { busy: true, zap: !force && t?.zap ? "ok" : "wait", tools: "wait", line: "", error: null } });
      try {
        set({ tools: await bridge.secAgent.prepare(force) });
        set((s) => ({ prep: { ...s.prep, busy: false } }));
      } catch (err) {
        set((s) => ({ prep: { ...s.prep, busy: false, error: errorText(err) } }));
        void get().loadTools();
      }
    },
    cancelPrepare: () => bridge.secAgent.cancelPrepare(),
    remove: async () => {
      try {
        set({ tools: await bridge.secAgent.remove() });
      } catch (err) {
        set((s) => ({ prep: { ...s.prep, error: errorText(err) } }));
      }
    },
    load: async (projectId) => {
      try {
        const list = await bridge.secAgent.list(projectId);
        set((s) => ({ tests: { ...s.tests, [projectId]: list } }));
      } catch {
        // fica o que já tinha
      }
    },
    start: async (projectId, conversationId, url, mode) => {
      set((s) => ({ error: { ...s.error, [projectId]: undefined } }));
      try {
        const t = await bridge.secAgent.start(projectId, conversationId, url, mode);
        set((s) => ({ tests: { ...s.tests, [projectId]: upsert(s.tests[projectId] ?? [], t) } }));
      } catch (err) {
        set((s) => ({ error: { ...s.error, [projectId]: errorText(err) } }));
      }
    },
    cancel: (projectId) => bridge.secAgent.cancel(projectId),
    answer: async (projectId, askId, ok) => {
      await bridge.secAgent.answer(projectId, askId, ok);
    },
    recheck: async (projectId, testId, findingId) => {
      try {
        const t = await bridge.secAgent.recheck(projectId, testId, findingId);
        set((s) => ({ tests: { ...s.tests, [projectId]: upsert(s.tests[projectId] ?? [], t) }, error: { ...s.error, [projectId]: undefined } }));
      } catch (err) {
        set((s) => ({ error: { ...s.error, [projectId]: errorText(err) } }));
      }
    },
  };
});
