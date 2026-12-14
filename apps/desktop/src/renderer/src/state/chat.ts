import { create } from "zustand";
import type { FileRef } from "@malha/engine/types";
import type { ChatEvent, ChatMessage, ConversationSummary, ReceiptCheckKind, ReceiptEvent } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import type { Validation } from "../lib/validate";
import { t } from "../lib/i18n";
import { useRun } from "./run";
import { useActivities } from "./activities";
import { useUi } from "./ui";
import { useConflicts } from "./conflicts";
import { errorText } from "../lib/errors";

// Modo conversa (pipeline com bloco de chat): a conversa aberta, as mensagens e o pedido em andamento.
// Cada pedido roda como uma run comum; o andamento ao vivo (janelas, log, permissões) vem de `useRun`.

interface ChatState {
  graphId: string | null;
  conversations: ConversationSummary[];
  current: ConversationSummary | null;
  messages: ChatMessage[];
  /** Um pedido desta conversa está rodando. */
  busy: boolean;
  /** De onde vem o grafo dos pedidos: o pipeline do editor ou o perfil de um agente. */
  source: () => Validation;
  /** Agentes já sabem a pasta: a conversa começa sozinha, no primeiro pedido. */
  autoStart: { cwd: string; isolate: boolean | "auto" } | null;
  /** O que conferir depois de cada pedido que mudar arquivos (vem do projeto). */
  checks: ReceiptCheckKind[];
  setChecks(checks: ReceiptCheckKind[]): void;
  /** A conversa a abrir quando o projeto dela carregar (veio da barra de sessões, de outro projeto). */
  wanted: string | null;
  want(id: string | null): void;
  /** Carrega as conversas do pipeline e abre a mais recente que ainda aceita pedidos (ou a `wanted`). */
  open(graphId: string, opts?: { source?: () => Validation; autoStart?: { cwd: string; isolate: boolean | "auto" } }): Promise<void>;
  select(id: string | null): Promise<void>;
  create(cwd: string, isolate: boolean | "auto"): Promise<boolean>;
  /** `only`: o pipeline só deste pedido (ex.: "@nome" na Conversa), no lugar do da tela. */
  send(text: string, model?: string, attachments?: FileRef[], only?: Validation, origin?: "telegram"): Promise<boolean>;
  /** Um pedido numa conversa nova, numa cópia própria (worktree), sem sair da conversa aberta. */
  sendBackground(text: string, cwd: string, model?: string): Promise<ConversationSummary | null>;
  cancel(): Promise<void>;
  act(kind: "integrate" | "discard"): Promise<void>;
  /** Uma sessão criada fora daqui (a de uma revisão): entra na lista e fica aberta. */
  adopt(conv: ConversationSummary): void;
  reveal(): Promise<void>;
  handleEvent(e: ChatEvent): void;
  handleReceipt(e: ReceiptEvent): void;
}

/** Antes de abrir uma conversa, não há de onde tirar o grafo. */
const noSource = (): Validation => ({ ok: false, issues: [t("Nenhum projeto aberto.")] });

const fail = (err: unknown) => useUi.getState().notify({ kind: "error", text: errorText(err) });

export const useChat = create<ChatState>((set, get) => ({
  graphId: null,
  conversations: [],
  current: null,
  messages: [],
  busy: false,
  source: noSource,
  autoStart: null,
  checks: [],
  setChecks: (checks) => set({ checks }),
  wanted: null,
  want: (wanted) => set({ wanted }),

  async open(graphId, opts) {
    const source = opts?.source ?? noSource;
    const autoStart = opts?.autoStart ?? null;
    if (get().graphId === graphId && get().current) {
      set({ source, autoStart });
      const wanted = get().wanted;
      if (wanted && wanted !== get().current?.id && get().conversations.some((c) => c.id === wanted)) {
        set({ wanted: null });
        await get().select(wanted);
      }
      return;
    }
    set({ graphId, source, autoStart, conversations: [], current: null, messages: [], busy: false });
    try {
      const conversations = await bridge.chat.list(graphId);
      if (get().graphId !== graphId) return; // já trocou de agente enquanto a lista vinha
      set({ conversations });
      const wanted = conversations.find((c) => c.id === get().wanted);
      if (wanted) set({ wanted: null });
      const latest = wanted ?? conversations.find((c) => c.state === "active");
      if (latest) await get().select(latest.id);
    } catch (err) {
      fail(err);
    }
  },

  async select(id) {
    // O Fio do time mostra só a sessão aberta: o andamento da outra continua por trás (e os pedidos dela, em janelas).
    if (!id) {
      useRun.getState().clear();
      return set({ current: null, messages: [], busy: false }); // sessão nova: o pedido da outra continua lá, não aqui
    }
    const current = get().conversations.find((c) => c.id === id) ?? null;
    set({ current, messages: [], busy: current?.busy ?? false });
    const live = current?.busy ? useActivities.getState().list.find((r) => r.conversationId === current.id) : undefined;
    if (live) void useRun.getState().focus(live.runId);
    else useRun.getState().clear();
    try {
      // O grafo é para o main dizer quem trabalhou em cada resposta (sem ele, só os textos).
      const v = get().source();
      const messages = await bridge.chat.messages(id, v.ok ? v.graph : undefined);
      if (get().current?.id !== id) return; // trocou de sessão no meio
      set({ messages });
      // Parada: o fio mostra os passos do último pedido dela.
      const last = live ? undefined : messages.findLast((m) => m.role === "assistant" && m.runId)?.runId;
      if (last) {
        const events = await bridge.history.events(last).catch(() => null);
        if (events && get().current?.id === id && !get().busy && useRun.getState().status !== "running") useRun.getState().openHistorical(events);
      }
    } catch (err) {
      fail(err);
    }
  },

  async create(cwd, isolate) {
    const graphId = get().graphId;
    if (!graphId) return false;
    try {
      const conv = await bridge.chat.create({ graphId, cwd, isolate });
      set((s) => ({ conversations: [conv, ...s.conversations], current: conv, messages: [], busy: false }));
      return true;
    } catch (err) {
      fail(err);
      return false;
    }
  },

  async send(text, model, attachments, only, origin) {
    if (!text.trim()) return false;
    const res = only ?? get().source();
    if (!res.ok) {
      useUi.getState().notify({ kind: "error", text: t("O time deste projeto tem um problema: {issue}", { issue: res.issues[0] ?? "" }) });
      return false;
    }
    const { autoStart } = get();
    if (!get().current && autoStart && !(await get().create(autoStart.cwd, autoStart.isolate))) return false;
    const { current } = get();
    if (!current) return false;
    // Os eventos da run podem chegar antes da resposta do main: a tela passa a acompanhar já.
    useRun.getState().expect();
    // A mensagem aparece na conversa na hora: antes de começar, o main tira a foto da pasta (para o "desfazer"),
    // o que leva alguns segundos num projeto grande. A guardada substitui esta quando ele responde.
    const shown: ChatMessage = {
      seq: (get().messages.at(-1)?.seq ?? 0) + 1,
      role: "user",
      text,
      runId: null,
      costUsd: 0,
      status: null,
      ts: new Date().toISOString(),
      ...(attachments?.length ? { attachments } : {}),
    };
    set((s) => ({ busy: true, messages: [...s.messages, shown] }));
    try {
      const { checks } = get();
      const out = await bridge.chat.send({ conversationId: current.id, graph: res.graph, text, model, ...(attachments?.length ? { attachments } : {}), ...(checks.length ? { checks } : {}), ...(origin ? { origin } : {}) });
      useRun.getState().adopt(out.runId);
      set((s) => ({
        // Trocou de sessão enquanto esperava: a mensagem fica só na conversa dela.
        messages: s.current?.id === current.id ? [...s.messages.filter((m) => m !== shown), out.message] : s.messages,
        current: s.current?.id === current.id ? { ...out.conversation, busy: true } : s.current,
        conversations: s.conversations.map((c) => (c.id === out.conversation.id ? out.conversation : c)),
      }));
      return true;
    } catch (err) {
      useRun.getState().giveUp();
      set((s) => ({ busy: false, messages: s.messages.filter((m) => m !== shown) }));
      fail(err);
      return false;
    }
  },

  async sendBackground(text, cwd, model) {
    const res = get().source();
    const { graphId, checks } = get();
    if (!res.ok || !graphId || !text.trim()) return null;
    try {
      const conv = await bridge.chat.create({ graphId, cwd, isolate: true });
      const out = await bridge.chat.send({ conversationId: conv.id, graph: res.graph, text, model, ...(checks.length ? { checks } : {}) });
      const summary = { ...out.conversation, busy: true };
      set((s) => (s.graphId === graphId ? { conversations: [summary, ...s.conversations.filter((c) => c.id !== summary.id)] } : {}));
      return summary;
    } catch (err) {
      fail(err);
      return null;
    }
  },

  async cancel() {
    const { current } = get();
    if (current) await bridge.chat.cancel(current.id).catch(fail);
  },

  async act(kind) {
    const { current } = get();
    if (!current) return;
    try {
      const res = await bridge.chat[kind](current.id);
      if (!res.ok && res.conflicts?.length) {
        // Bateu com a sua branch: abre os conflitos na aba Código (nada mudou na sua branch ainda).
        useUi.getState().notify({ kind: "info", text: res.message });
        useUi.getState().setSessionTab("code");
        await useConflicts.getState().start(current.id);
        return;
      }
      useUi.getState().notify({ kind: res.ok ? "info" : "error", text: res.message });
      if (!res.ok) return;
      const state = kind === "integrate" ? "integrated" : "discarded";
      set((s) => ({
        current: s.current ? { ...s.current, state } : null,
        conversations: s.conversations.map((c) => (c.id === current.id ? { ...c, state } : c)),
      }));
    } catch (err) {
      fail(err);
    }
  },

  adopt(conv) {
    useRun.getState().clear();
    set((s) => ({ conversations: [conv, ...s.conversations.filter((c) => c.id !== conv.id)], current: conv, messages: [], busy: false }));
  },

  async reveal() {
    const { current } = get();
    if (current) await bridge.chat.reveal(current.id).catch(fail);
  },

  handleEvent(e) {
    set((s) => ({
      conversations: s.conversations.map((c) => (c.id === e.conversationId ? e.conversation : c)),
      ...(s.current?.id === e.conversationId
        ? { current: e.conversation, messages: [...s.messages, e.message], busy: false }
        : {}),
    }));
  },

  handleReceipt(e) {
    set((s) => (s.current?.id === e.conversationId ? { messages: s.messages.map((m) => (m.seq === e.seq ? { ...m, receipt: e.receipt } : m)) } : {}));
  },
}));

let subscribed = false;
export function initChatListeners(): void {
  if (subscribed) return;
  subscribed = true;
  bridge.chat.onEvent((e) => useChat.getState().handleEvent(e));
  bridge.chat.onReceipt((e) => useChat.getState().handleReceipt(e));
}
