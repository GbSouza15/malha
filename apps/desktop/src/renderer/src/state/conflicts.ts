import { create } from "zustand";
import type { ConversationMerge, MergeFinishResult } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { buildContent, conflictBlocks } from "../lib/mergeContent";
import { useUi } from "./ui";

// Os conflitos de juntar a sessão aberta. A cópia temporária vive no processo principal; aqui ficam as escolhas de
// cada bloco até o arquivo inteiro estar decidido (aí ele vai resolvido para a cópia).

type Decisions = Record<string, Record<number, string[]>>;

interface ConflictsState {
  conversationId: string | null;
  merge: ConversationMerge | null;
  decisions: Decisions;
  busy: boolean;
  /** As conferências que falharam ao concluir (aí dá para concluir mesmo assim). */
  failed: MergeFinishResult | null;
  /** Abre (ou retoma) os conflitos da sessão. */
  start(conversationId: string): Promise<void>;
  /** Mostra os conflitos desta sessão, se houver (troca de sessão). */
  load(conversationId: string | null): Promise<void>;
  decide(path: string, block: number, lines: string[]): Promise<void>;
  undecide(path: string, block: number): void;
  take(path: string, side: "ours" | "theirs"): Promise<void>;
  finish(force: boolean): Promise<boolean>;
  abort(): Promise<void>;
}

const fail = (err: unknown) => useUi.getState().notify({ kind: "error", text: errorText(err) });

export const useConflicts = create<ConflictsState>((set, get) => ({
  conversationId: null,
  merge: null,
  decisions: {},
  busy: false,
  failed: null,

  async start(conversationId) {
    set({ busy: true, conversationId, failed: null });
    try {
      const merge = await bridge.conflicts.start(conversationId);
      if (get().conversationId === conversationId) set({ merge, decisions: {} });
    } catch (err) {
      fail(err);
    } finally {
      set({ busy: false });
    }
  },

  async load(conversationId) {
    if (conversationId === get().conversationId && get().merge) return;
    set({ conversationId, merge: null, decisions: {}, failed: null });
    if (!conversationId) return;
    const merge = await bridge.conflicts.get(conversationId).catch(() => null);
    if (get().conversationId === conversationId) set({ merge });
  },

  async decide(path, block, lines) {
    const { merge, conversationId } = get();
    const file = merge?.files.find((f) => f.path === path);
    if (!merge || !file || !conversationId) return;
    const decisions = { ...get().decisions, [path]: { ...get().decisions[path], [block]: lines } };
    set({ decisions });
    const content = buildContent(file, decisions[path]);
    if (content === null) return; // ainda falta decidir outro bloco deste arquivo
    set({ busy: true });
    try {
      set({ merge: await bridge.conflicts.resolve(conversationId, path, { content }) });
    } catch (err) {
      fail(err);
    } finally {
      set({ busy: false });
    }
  },

  undecide(path, block) {
    const mine = { ...get().decisions[path] };
    delete mine[block];
    set({ decisions: { ...get().decisions, [path]: mine } });
  },

  async take(path, side) {
    const { conversationId } = get();
    if (!conversationId) return;
    set({ busy: true });
    try {
      set({ merge: await bridge.conflicts.resolve(conversationId, path, { take: side }) });
    } catch (err) {
      fail(err);
    } finally {
      set({ busy: false });
    }
  },

  async finish(force) {
    const { conversationId } = get();
    if (!conversationId) return false;
    set({ busy: true, failed: null });
    try {
      const res = await bridge.conflicts.finish(conversationId, force);
      if (!res.ok) {
        set({ failed: res });
        if (!res.checks) fail(new Error(res.message));
        return false;
      }
      useUi.getState().notify({ kind: "info", text: res.message });
      set({ merge: null, decisions: {} });
      return true;
    } catch (err) {
      fail(err);
      return false;
    } finally {
      set({ busy: false });
    }
  },

  async abort() {
    const { conversationId } = get();
    if (!conversationId) return;
    await bridge.conflicts.abort(conversationId).catch(fail);
    set({ merge: null, decisions: {}, failed: null });
  },
}));

export { buildContent, conflictBlocks };
