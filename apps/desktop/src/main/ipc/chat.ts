import { randomUUID } from "node:crypto";
import { resolve, sep } from "node:path";
import { ipcMain, shell } from "electron";
import { createRunWorktree, discardRunWorktree, integrateRunWorktree, type RunOptions, type WorkspaceInfo, usageOfEvents } from "@malha/engine";
import { conversationTitle, memoryFor, planTurn, REPLY_EVENT_TYPES, replyOf, type TurnReply } from "@malha/conversation";
import { parseGraph, type Graph } from "@malha/graph-schema";
import type { ConversationRow, MessageRow } from "@malha/store-sqlite";
import { checkAttachments } from "../attachments";
import { IPC, type ChatMessage, type ConversationSummary, type SendChatArgs, type StartChatArgs } from "../../shared/api";
import { activeOfConversation, assertCapacity, assertDirectory, attachmentsRoot, audit, deliveredFiles, enforcePlan, exclusive, formatError, getStore, parseGraphArg, trusted, withAgents, worktreeRoot } from "./context";
import { makeRunner } from "./runners";
import { launch } from "./runs";

// Conversas: cada pedido vira uma execução curta com memória.

function conversationOf(id: unknown): ConversationRow {
  const conv = typeof id === "string" ? getStore().getConversation(id) : undefined;
  if (!conv) throw new Error("conversa não encontrada");
  return conv;
}

/** O worktree de uma conversa, se for seguro mexer nele: criado pelo app, ainda ativo e sem pedido rodando. */
function conversationWorkspace(id: unknown): { conv: ConversationRow; info: WorkspaceInfo } {
  const conv = conversationOf(id);
  if (activeOfConversation(conv.id)) throw new Error("espere o pedido em andamento terminar");
  const info = conv.workspace;
  if (!info) throw new Error("esta conversa trabalha direto na pasta: não há o que integrar ou descartar");
  if (conv.state !== "active") throw new Error(`esta conversa já foi ${conv.state === "integrated" ? "integrada" : "descartada"}`);
  if (!resolve(info.path).startsWith(resolve(worktreeRoot()) + sep) || !info.branch.startsWith("malha/")) {
    throw new Error("o worktree desta conversa não foi criado por este app; por segurança não será alterado");
  }
  return { conv, info };
}

function toSummary(c: ConversationRow): ConversationSummary {
  return {
    id: c.id,
    graphId: c.graphId,
    title: c.title,
    cwd: c.cwd,
    workCwd: c.workCwd,
    branch: c.workspace?.branch ?? null,
    costUsd: c.costUsd,
    state: c.state,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    busy: !!activeOfConversation(c.id),
  };
}

function toMessage(m: MessageRow, reply?: TurnReply): ChatMessage {
  return {
    seq: m.seq,
    role: m.role,
    text: m.text,
    runId: m.runId,
    costUsd: m.costUsd,
    status: m.status,
    ts: m.ts,
    ...(reply ? { steps: reply.steps, calls: reply.calls } : {}),
    ...(m.attachments?.length ? { attachments: m.attachments } : {}),
    ...(m.usage ? { usage: m.usage } : {}),
  };
}

// ── Recados para os agentes ──
// Uma caixa por conversa (só na memória): o recado espera o agente começar, ou faz ele voltar assim que terminar o
// passo. Recado que não chegou a ninguém neste pedido fica para o próximo pedido da mesma conversa.
const NOTE_MAX = 2_000;
const NOTES_PER_AGENT = 10;
const inboxes = new Map<string, Map<string, string[]>>();
const inboxOf = (conversationId: string) => {
  let box = inboxes.get(conversationId);
  if (!box) inboxes.set(conversationId, (box = new Map()));
  return box;
};
const pendingOf = (conversationId: string): Record<string, string[]> => Object.fromEntries([...inboxOf(conversationId)].filter(([, l]) => l.length > 0));
const inboxFor = (conversationId: string): NonNullable<RunOptions["inbox"]> => ({
  take: (nodeId) => {
    const box = inboxOf(conversationId);
    const notes = box.get(nodeId) ?? [];
    box.delete(nodeId);
    return notes;
  },
  has: (nodeId) => (inboxOf(conversationId).get(nodeId)?.length ?? 0) > 0,
});

export function registerChat(): void {
  ipcMain.handle(IPC.chatList, (event, graphId: unknown): ConversationSummary[] => {
    trusted(event);
    if (typeof graphId !== "string") throw new Error("graphId inválido");
    return getStore().listConversations(graphId).map(toSummary);
  });

  ipcMain.handle(IPC.chatCreate, async (event, args: StartChatArgs): Promise<ConversationSummary> => {
    trusted(event);
    if (typeof args?.graphId !== "string" || !args.graphId) throw new Error("graphId inválido");
    if (typeof args.cwd !== "string") throw new Error("escolha a pasta de trabalho");
    await assertDirectory(args.cwd);
    const id = randomUUID();
    let workspace: WorkspaceInfo | null = null;
    if (args.isolate) {
      try {
        workspace = await createRunWorktree({ cwd: args.cwd, root: worktreeRoot(), runId: id, prefix: "chat" });
      } catch (err) {
        throw new Error(`não foi possível isolar a conversa: ${formatError(err)} (desmarque "isolar" para trabalhar direto na pasta)`);
      }
    }
    const row = getStore().createConversation({ id, graphId: args.graphId, title: "Nova conversa", cwd: args.cwd, workCwd: workspace?.path ?? args.cwd, workspace });
    return toSummary(row);
  });

  ipcMain.handle(IPC.chatMessages, (event, id: unknown, graphArg?: unknown): ChatMessage[] => {
    trusted(event);
    const conv = conversationOf(id);
    let graph: Graph | undefined;
    try {
      graph = graphArg === undefined ? undefined : parseGraph(graphArg);
    } catch {
      graph = undefined; // sem o grafo, as respostas saem sem a lista de etapas
    }
    return getStore()
      .listMessages(conv.id)
      .map((m) => toMessage(m, graph && m.runId ? replyOf(graph, getStore().getEventsOfTypes(m.runId, [...REPLY_EVENT_TYPES])) : undefined));
  });

  ipcMain.handle(IPC.chatSend, async (event, args: SendChatArgs) => {
    const win = trusted(event);
    assertCapacity();
    const graph = withAgents(parseGraphArg(args?.graph));
    enforcePlan(graph);
    const db = getStore();
    const conv = conversationOf(args.conversationId);
    // Um pedido por vez: o segundo envio nem grava a mensagem
    if (activeOfConversation(conv.id)) throw new Error("espere o pedido em andamento terminar");
    if (conv.graphId !== graph.id) throw new Error("esta conversa é de outro pipeline");
    if (conv.state !== "active") throw new Error(`esta conversa já foi ${conv.state === "integrated" ? "integrada" : "descartada"}: comece outra`);
    if (typeof args.text !== "string") throw new Error("mensagem inválida");
    await assertDirectory(conv.workCwd);
    const plan = planTurn(graph, args.text, conv.costUsd);
    if (!plan.ok) throw new Error(plan.reason);
    const runner = makeRunner(graph, args.model);
    const attachments = await checkAttachments(attachmentsRoot(), args.attachments);

    const first = db.listMessages(conv.id).length === 0;
    const runId = randomUUID();
    const sessions = { ...conv.sessions };
    launch(win, {
      runner,
      graph: plan.graph,
      task: plan.task,
      cwd: conv.workCwd,
      runId,
      conversationId: conv.id,
      isolated: conv.workspace !== null,
      attachments,
      memoryFor: memoryFor(graph, sessions, () => db.updateConversation(conv.id, { sessions })),
      inbox: inboxFor(conv.id),
      onDone: () => {
        const events = db.getEvents(runId);
        const reply = replyOf(graph, events);
        const status = reply.status === "running" ? "failed" : reply.status;
        const delivered = deliveredFiles(events);
        const usage = usageOfEvents(events).total;
        const msg = db.addMessage({
          conversationId: conv.id,
          role: "assistant",
          text: reply.text,
          runId,
          costUsd: reply.costUsd,
          status,
          ...(delivered.length ? { attachments: delivered } : {}),
          ...(usage ? { usage } : {}),
        });
        const cur = db.getConversation(conv.id);
        if (!cur) return; // a conversa foi apagada enquanto respondia
        const updated = db.updateConversation(conv.id, { costUsd: cur.costUsd + reply.costUsd });
        if (!win.isDestroyed()) {
          win.webContents.send(IPC.chatEvent, { conversationId: conv.id, message: toMessage(msg, reply), conversation: { ...toSummary(updated), busy: false } });
        }
      },
    });
    // Só depois de a execução começar: um envio recusado (outro pedido em andamento, sem vaga) não deixa mensagem sem resposta
    const userMsg = db.addMessage({ conversationId: conv.id, role: "user", text: args.text.trim(), runId: null, costUsd: 0, status: null, ...(attachments.length ? { attachments } : {}) });
    if (first) db.updateConversation(conv.id, { title: conversationTitle(args.text) });
    return { runId, message: toMessage(userMsg), conversation: toSummary(db.getConversation(conv.id)!) };
  });

  ipcMain.handle(IPC.chatNote, (event, id: unknown, nodeId: unknown, text: unknown): Record<string, string[]> => {
    trusted(event);
    const conv = conversationOf(id);
    if (typeof nodeId !== "string" || !nodeId) throw new Error("agente inválido");
    if (typeof text !== "string" || !text.trim()) throw new Error("escreva o recado");
    if (conv.state !== "active") throw new Error("esta conversa já terminou");
    const box = inboxOf(conv.id);
    const list = box.get(nodeId) ?? [];
    if (list.length >= NOTES_PER_AGENT) throw new Error("já há recados demais esperando este agente");
    box.set(nodeId, [...list, text.trim().slice(0, NOTE_MAX)]);
    return pendingOf(conv.id);
  });

  ipcMain.handle(IPC.chatNotes, (event, id: unknown): Record<string, string[]> => {
    trusted(event);
    return pendingOf(conversationOf(id).id);
  });

  ipcMain.handle(IPC.chatCancel, (event, id: unknown) => {
    trusted(event);
    if (typeof id === "string") activeOfConversation(id)?.abort.abort();
  });

  ipcMain.handle(IPC.chatIntegrate, async (event, id: unknown) => {
    trusted(event);
    return exclusive(`chat:${String(id)}`, async () => {
      const { conv, info } = conversationWorkspace(id);
      const res = await integrateRunWorktree(info);
      if (!res.ok) {
        return { ok: false, message: `não foi possível integrar: ${res.message}. O worktree continua intacto; resolva e tente de novo.` };
      }
      await discardRunWorktree(info).catch(() => undefined);
      getStore().updateConversation(conv.id, { state: "integrated" });
      audit({ kind: "chat.integrated", repo: conv.cwd, title: conv.title, branch: info.branch, into: res.into });
      return { ok: true, message: `Integrado em "${res.into}" (commit ${res.commit.slice(0, 7)}). O worktree da conversa foi removido.` };
    });
  });

  ipcMain.handle(IPC.chatDiscard, async (event, id: unknown) => {
    trusted(event);
    return exclusive(`chat:${String(id)}`, async () => {
      const { conv, info } = conversationWorkspace(id);
      await discardRunWorktree(info);
      getStore().updateConversation(conv.id, { state: "discarded" });
      audit({ kind: "chat.discarded", repo: conv.cwd, title: conv.title, branch: info.branch });
      return { ok: true, message: `Worktree e branch "${info.branch}" removidos.` };
    });
  });

  ipcMain.handle(IPC.chatReveal, async (event, id: unknown) => {
    trusted(event);
    const err = await shell.openPath(conversationOf(id).workCwd);
    if (err) throw new Error(err);
  });

}
