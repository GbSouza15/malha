import { create } from "zustand";
import { GRAPH_SCHEMA_VERSION } from "@malha/graph-schema";
import { TALK_GRAPH_ID, type ChatMessage, type ConversationSummary } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { t } from "../lib/i18n";
import { diagramHint } from "../lib/squad";
import { loadPref, savePref } from "../lib/prefs";
import { useUi } from "./ui";

// O modo Conversa: conversar com a IA sem projeto e sem ferramentas (por isso responde mais rápido). Cada conversa
// fica guardada como as sessões; a resposta aparece enquanto a IA escreve.

export const TALK_AGENT = "ia";
const TALK_CHAT = "chat";
/** Padrão: o Sonnet, rápido para conversa. */
export const TALK_DEFAULT_MODEL = "sonnet";

/** O grafo de cada pedido: o chat (com memória da conversa) e uma IA que só escreve. */
export function talkGraph(): unknown {
  return {
    version: GRAPH_SCHEMA_VERSION,
    id: TALK_GRAPH_ID,
    name: t("Conversa"),
    entry: TALK_CHAT,
    nodes: [
      { id: TALK_CHAT, type: "chat", label: t("Conversa"), instructions: "", memory: true, position: { x: 0, y: 0 } },
      {
        id: TALK_AGENT,
        type: "agent",
        label: "Claude",
        role: "Claude",
        position: { x: 380, y: 0 },
        systemPrompt: [
          t(
            "Você está no modo Conversa do Malha: só conversa, sem acesso a arquivos, comandos ou à internet. Responda direto ao ponto, em Markdown, no idioma da pessoa. Se ela pedir para mexer num projeto, ajude com o raciocínio e o código, e lembre que no modo Código o time faz a mudança na pasta.",
          ),
          diagramHint(),
        ].join(" "),
        permissionMode: "dontAsk",
        allowedTools: [],
      },
    ],
    edges: [{ id: `${TALK_CHAT}-${TALK_AGENT}`, from: TALK_CHAT, to: TALK_AGENT }],
  };
}

interface TalkState {
  conversations: ConversationSummary[];
  current: ConversationSummary | null;
  messages: ChatMessage[];
  busy: boolean;
  /** O pedido em andamento (para mostrar a resposta enquanto a IA escreve). */
  runId: string | null;
  /** O último trecho completo que a IA já escreveu neste pedido. */
  partial: string;
  model: string;
  loaded: boolean;
  load(): Promise<void>;
  select(id: string | null): Promise<void>;
  send(text: string): Promise<boolean>;
  cancel(): Promise<void>;
  setModel(model: string): void;
}

const fail = (err: unknown) => useUi.getState().notify({ kind: "error", text: errorText(err) });

export const useTalk = create<TalkState>((set, get) => ({
  conversations: [],
  current: null,
  messages: [],
  busy: false,
  runId: null,
  partial: "",
  model: loadPref("malha.talk.model", TALK_DEFAULT_MODEL),
  loaded: false,

  async load() {
    try {
      const conversations = await bridge.chat.list(TALK_GRAPH_ID);
      set({ conversations, loaded: true });
      if (!get().current && conversations[0]) await get().select(conversations[0].id);
    } catch (err) {
      set({ loaded: true });
      fail(err);
    }
  },

  async select(id) {
    if (!id) return set({ current: null, messages: [], busy: false, runId: null, partial: "" });
    const current = get().conversations.find((c) => c.id === id) ?? null;
    set({ current, messages: [], busy: current?.busy ?? false, runId: null, partial: "" });
    try {
      const messages = await bridge.chat.messages(id, talkGraph());
      if (get().current?.id === id) set({ messages });
    } catch (err) {
      fail(err);
    }
  },

  async send(text) {
    if (!text.trim() || get().busy) return false;
    let current = get().current;
    if (!current) {
      try {
        current = await bridge.chat.create({ graphId: TALK_GRAPH_ID, cwd: "" });
        set((s) => ({ conversations: [current!, ...s.conversations], current }));
      } catch (err) {
        fail(err);
        return false;
      }
    }
    const conv = current;
    const shown: ChatMessage = { seq: (get().messages.at(-1)?.seq ?? 0) + 1, role: "user", text, runId: null, costUsd: 0, status: null, ts: new Date().toISOString() };
    set((s) => ({ busy: true, partial: "", runId: null, messages: [...s.messages, shown] }));
    try {
      const out = await bridge.chat.send({ conversationId: conv.id, graph: talkGraph(), text, model: get().model || undefined });
      set((s) =>
        s.current?.id === conv.id
          ? {
              runId: out.runId,
              messages: [...s.messages.filter((m) => m !== shown), out.message],
              current: { ...out.conversation, busy: true },
              conversations: s.conversations.map((c) => (c.id === out.conversation.id ? out.conversation : c)),
            }
          : {},
      );
      return true;
    } catch (err) {
      set((s) => ({ busy: false, messages: s.messages.filter((m) => m !== shown) }));
      fail(err);
      return false;
    }
  },

  async cancel() {
    const { current } = get();
    if (current) await bridge.chat.cancel(current.id).catch(fail);
  },

  setModel(model) {
    savePref("malha.talk.model", model);
    set({ model });
  },
}));

let subscribed = false;
/** A resposta pronta (e a conversa com o título novo) chega pelo mesmo evento das sessões. */
export function initTalkListeners(): void {
  if (subscribed) return;
  subscribed = true;
  bridge.chat.onEvent((e) => {
    if (e.conversation.graphId !== TALK_GRAPH_ID) return;
    useTalk.setState((s) => ({
      conversations: [e.conversation, ...s.conversations.filter((c) => c.id !== e.conversationId)],
      ...(s.current?.id === e.conversationId ? { current: e.conversation, messages: [...s.messages, e.message], busy: false, runId: null, partial: "" } : {}),
    }));
  });
  bridge.run.onEvent((e) => {
    const { runId } = useTalk.getState();
    if (!runId || e.runId !== runId) return;
    if (e.type === "node.progress" && e.kind === "text") useTalk.setState({ partial: e.text });
  });
}
