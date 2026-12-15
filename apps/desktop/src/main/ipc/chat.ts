import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { mkdir } from "node:fs/promises";
import { app, ipcMain, shell, type BrowserWindow } from "electron";
import { commitAll, createRunWorktree, discardRunWorktree, git, integrateRunWorktree, type RunOptions, type WorkspaceInfo, usageOfEvents } from "@malha/engine";
import { conversationTitle, memoryFor, planTurn, REPLY_EVENT_TYPES, replyOf, type TurnReply } from "@malha/conversation";
import { parseGraph, type Graph } from "@malha/graph-schema";
import type { ConversationRow, MessageRow } from "@malha/store-sqlite";
import { checkAttachments } from "../attachments";
import { createPullRequest, failedRunLog, pullRequestStatus } from "../github";
import { actionsRunId, prFeedbackTask, type PrStatus } from "../../shared/prCycle";
import { lastResults, runReceiptChecks } from "../receipt";
import { noteUserEdit, readSessionFile, takeUserEditsNote, writeSessionFile } from "../code-files";
import { listProjectFiles } from "../project-files";
import { talkGraphProblem } from "../talk";
import { changesSince, markAfter, markBefore, requestChanges, restorePointOf, undoRequest } from "../restore";
import { reviewTargetOf } from "../reviews";
import {
  IPC,
  TALK_GRAPH_ID,
  checkReceiptKinds,
  type ChatMessage,
  type ConversationSummary,
  type ReceiptCheckKind,
  type ReceiptEvent,
  type RequestChanges,
  type RequestReceipt,
  type SendChatArgs,
  type SessionChanges,
  type SessionFile,
  type StartChatArgs,
  type UndoResult,
} from "../../shared/api";
import { actives, activeOfConversation, assertCapacity, assertDirectory, attachmentsRoot, audit, deliveredFiles, exclusive, formatError, getStore, parseGraphArg, samePlace, trusted, withAgents, worktreeRoot } from "./context";
import { dropMerge } from "./conflicts";
import { makeRunner } from "./runners";
import { launch } from "./runs";

// Conversas: cada pedido vira uma execução curta com memória.

/** A foto de "depois" de cada pedido ainda sendo gravada (o próximo pedido e o "desfazer" esperam por ela). */
const afterPhotos = new Map<string, Promise<unknown>>();
const settled = (key: string) => afterPhotos.get(key) ?? Promise.resolve();
/** As fotos de antes ainda saindo, por pedido (são tiradas junto com o começo dele). */
const befores = new Map<string, Promise<unknown>>();

/** As conferências do recibo rodando, por conversa: um pedido novo (ou o "desfazer") interrompe. */
const checking = new Map<string, AbortController>();
const stopChecks = (conversationId: string) => {
  checking.get(conversationId)?.abort();
  checking.delete(conversationId);
};

const isRepo = async (cwd: string) => {
  const r = await git(cwd, ["rev-parse", "--is-inside-work-tree"]).catch(() => null);
  return r?.code === 0 && r.stdout.trim() === "true";
};

/** O pedido é desta conversa (o runId vem da tela). */
function runOfConversation(conv: ConversationRow, runId: unknown): string {
  if (typeof runId !== "string" || !getStore().listMessages(conv.id).some((m) => m.runId === runId)) throw new Error("pedido não encontrado nesta conversa");
  return runId;
}

/**
 * De onde contar o que a sessão mudou: o commit de onde a cópia (worktree) saiu, ou a foto de antes do primeiro pedido.
 * No primeiro pedido, enquanto ele ainda roda, a foto é a dele (a resposta ainda não foi gravada).
 */
async function sessionBase(conv: ConversationRow): Promise<string | null> {
  if (conv.state === "active" && conv.workspace) return conv.workspace.baseCommit;
  const first = getStore()
    .listMessages(conv.id)
    .find((m) => m.runId)?.runId ?? activeOfConversation(conv.id)?.runId;
  if (!first) return null;
  // A foto é tirada junto com o começo do pedido: espera ela, se ainda estiver saindo.
  return (await restorePointOf(conv.workCwd, first)) ?? (await befores.get(first)?.then(() => restorePointOf(conv.workCwd, first))) ?? null;
}

export function conversationOf(id: unknown): ConversationRow {
  const conv = typeof id === "string" ? getStore().getConversation(id) : undefined;
  if (!conv) throw new Error("conversa não encontrada");
  return conv;
}

/** O worktree de uma conversa, se for seguro mexer nele: criado pelo app, ainda ativo e sem pedido rodando. */
export function conversationWorkspace(id: unknown): { conv: ConversationRow; info: WorkspaceInfo } {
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

export function toSummary(c: ConversationRow): ConversationSummary {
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
    review: reviewTargetOf(c),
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
    ...(m.receipt ? { receipt: m.receipt as unknown as RequestReceipt } : {}),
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
// Ler não cria caixa: só quem manda recado cria. A caixa sai quando a conversa é juntada ou descartada.
const pendingOf = (conversationId: string): Record<string, string[]> => Object.fromEntries([...(inboxes.get(conversationId) ?? [])].filter(([, l]) => l.length > 0));
// Quem está esperando recado agora (o líder trabalhando recebe no meio do trabalho), por "conversa|agente".
const noteListeners = new Map<string, Set<() => void>>();
const inboxFor = (conversationId: string): NonNullable<RunOptions["inbox"]> => ({
  take: (nodeId) => {
    const box = inboxes.get(conversationId);
    const notes = box?.get(nodeId) ?? [];
    box?.delete(nodeId);
    if (box && box.size === 0) inboxes.delete(conversationId);
    return notes;
  },
  has: (nodeId) => (inboxes.get(conversationId)?.get(nodeId)?.length ?? 0) > 0,
  subscribe: (nodeId, listener) => {
    const key = `${conversationId}|${nodeId}`;
    const set = noteListeners.get(key) ?? new Set();
    noteListeners.set(key, set.add(listener));
    return () => {
      set.delete(listener);
      if (set.size === 0) noteListeners.delete(key);
    };
  },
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
    // Modo Conversa: sem projeto. A pasta é uma do Malha (vazia), nunca a que a tela mandar.
    if (args.graphId === TALK_GRAPH_ID) {
      const dir = join(app.getPath("userData"), "conversa");
      await mkdir(dir, { recursive: true });
      const row = getStore().createConversation({ id: randomUUID(), graphId: TALK_GRAPH_ID, title: "Nova conversa", cwd: dir, workCwd: dir, workspace: null });
      return toSummary(row);
    }
    if (typeof args.cwd !== "string") throw new Error("escolha a pasta de trabalho");
    await assertDirectory(args.cwd);
    const id = randomUUID();
    let workspace: WorkspaceInfo | null = null;
    // "auto": cópia própria só quando outra execução já trabalha nesta pasta (e ela é um repositório git).
    const isolate = args.isolate === "auto" ? [...actives.values()].some((r) => samePlace(r.cwd, args.cwd)) && (await isRepo(args.cwd)) : args.isolate === true;
    if (isolate) {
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
    const db = getStore();
    const conv = conversationOf(args.conversationId);
    // Um pedido por vez: o segundo envio nem grava a mensagem
    if (activeOfConversation(conv.id)) throw new Error("espere o pedido em andamento terminar");
    if (conv.graphId !== graph.id) throw new Error("esta conversa é de outro pipeline");
    const talk = conv.graphId === TALK_GRAPH_ID;
    if (talk) {
      const problem = talkGraphProblem(graph);
      if (problem) throw new Error(problem);
    }
    if (conv.state !== "active") throw new Error(`esta conversa já foi ${conv.state === "integrated" ? "integrada" : "descartada"}: comece outra`);
    if (typeof args.text !== "string") throw new Error("mensagem inválida");
    await assertDirectory(conv.workCwd);
    // O que a pessoa editou à mão no modo Código vai junto, para o time não desfazer (só no pedido, não na mensagem).
    const plan = planTurn(graph, args.text + takeUserEditsNote(conv.id), conv.costUsd);
    if (!plan.ok) throw new Error(plan.reason);
    // Numa revisão a pasta é o código de outra pessoa: o CLAUDE.md que o PR trouxe não vira instrução do time.
    // Se o plano acabar no meio, quem assume recebe as últimas falas da conversa.
    const history = () =>
      db
        .listMessages(conv.id)
        .slice(-12)
        .map((m) => `${m.role === "user" ? "Pessoa" : "Resposta"}: ${m.text.replace(/\s+/g, " ").trim().slice(0, 600)}`)
        .join("\n");
    const runner = makeRunner(graph, args.model, { ...(conv.review ? { instructionsFrom: conv.cwd } : {}), history });
    const attachments = await checkAttachments(attachmentsRoot(), args.attachments);
    const checks = args.checks === undefined ? [] : checkReceiptKinds(args.checks);
    // As conferências do pedido anterior param: a pasta vai mudar de novo.
    stopChecks(conv.id);

    const first = db.listMessages(conv.id).length === 0;
    const runId = randomUUID();
    // Ponto de restauração: a foto da pasta antes do pedido (só em repositório git), depois da foto do anterior.
    await settled(conv.id);
    // Ao mesmo tempo que o pedido começa: a foto leva um tempo num projeto grande, e o agente só mexe em arquivos
    // depois de ligar o processo e ouvir o modelo (segundos). O motor tira a foto dele antes de o agente começar.
    const restorableP = talk ? Promise.resolve(false) : markBefore(conv.workCwd, runId).catch(() => false);
    befores.set(runId, restorableP);
    void restorableP.finally(() => setTimeout(() => befores.delete(runId), 60_000));
    const sessions = { ...conv.sessions };
    const startedAt = Date.now();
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
        const photo: Promise<unknown> = restorableP.then((ok) => ok && markAfter(conv.workCwd, runId).catch(() => false));
        afterPhotos.set(conv.id, photo);
        afterPhotos.set(runId, photo);
        void photo.finally(() => {
          if (afterPhotos.get(conv.id) === photo) afterPhotos.delete(conv.id);
          setTimeout(() => afterPhotos.delete(runId), 60_000);
        });
        const events = db.getEvents(runId);
        const reply = replyOf(graph, events);
        const status = reply.status === "running" ? "failed" : reply.status;
        const delivered = deliveredFiles(events);
        const usage = usageOfEvents(events).total;
        const wantsChecks = checks.length > 0 && status === "completed";
        const receipt: RequestReceipt = { durationMs: Date.now() - startedAt, ...(wantsChecks ? { checking: true } : {}) };
        const msg = db.addMessage({
          conversationId: conv.id,
          role: "assistant",
          text: reply.text,
          runId,
          costUsd: reply.costUsd,
          status,
          ...(delivered.length ? { attachments: delivered } : {}),
          ...(usage ? { usage } : {}),
          receipt: receipt as unknown as Record<string, unknown>,
        });
        if (wantsChecks) {
          const before = lastResults(db.listMessages(conv.id).filter((m) => m.role === "assistant" && m.seq < msg.seq).map((m) => m.receipt as RequestReceipt | undefined));
          void restorableP.then((restorable) => checkAfter({ win, conversationId: conv.id, seq: msg.seq, cwd: conv.workCwd, isolated: conv.workspace !== null, runId, restorable, photo, receipt, checks, before }));
        }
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
    if (first && !reviewTargetOf(conv)) db.updateConversation(conv.id, { title: conversationTitle(args.text) });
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
    for (const listener of noteListeners.get(`${conv.id}|${nodeId}`) ?? []) listener();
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
      if (reviewTargetOf(conv)) throw new Error("uma sessão de revisão não é juntada: o código é do PR. Encerre a revisão quando terminar.");
      const res = await integrateRunWorktree(info);
      if (!res.ok) {
        return res.conflicts.length
          ? { ok: false, conflicts: res.conflicts, message: `deu conflito em ${res.conflicts.length} arquivo(s) com a sua branch. Nada mudou nela: dá para resolver bloco a bloco.` }
          : { ok: false, message: `não foi possível integrar: ${res.message}. O worktree continua intacto; resolva e tente de novo.` };
      }
      await discardRunWorktree(info).catch(() => undefined);
      await dropMerge(conv.id);
      inboxes.delete(conv.id);
      getStore().updateConversation(conv.id, { state: "integrated" });
      audit({ kind: "chat.integrated", repo: conv.cwd, title: conv.title, branch: info.branch, into: res.into });
      return { ok: true, message: `Integrado em "${res.into}" (commit ${res.commit.slice(0, 7)}). O worktree da conversa foi removido.` };
    });
  });

  ipcMain.handle(IPC.chatDiscard, async (event, id: unknown) => {
    trusted(event);
    return exclusive(`chat:${String(id)}`, async () => {
      const { conv, info } = conversationWorkspace(id);
      await dropMerge(conv.id);
      await discardRunWorktree(info);
      inboxes.delete(conv.id);
      getStore().updateConversation(conv.id, { state: "discarded" });
      audit({ kind: "chat.discarded", repo: conv.cwd, title: conv.title, branch: info.branch });
      return { ok: true, message: `Worktree e branch "${info.branch}" removidos.` };
    });
  });

  ipcMain.handle(IPC.chatChanges, async (event, id: unknown, runId: unknown): Promise<RequestChanges | null> => {
    trusted(event);
    const conv = conversationOf(id);
    const run = runOfConversation(conv, runId);
    await settled(run);
    return requestChanges(conv.workCwd, run).catch(() => null);
  });

  ipcMain.handle(IPC.chatUndo, async (event, id: unknown, runId: unknown): Promise<UndoResult> => {
    trusted(event);
    return exclusive(`chat:${String(id)}`, async () => {
      const conv = conversationOf(id);
      const run = runOfConversation(conv, runId);
      // Ninguém trabalhando na pasta enquanto ela volta.
      if ([...actives.values()].some((r) => r.conversationId === conv.id || samePlace(r.cwd, conv.workCwd))) throw new Error("espere o que está rodando nesta pasta terminar");
      stopChecks(conv.id);
      await settled(run);
      const res = await undoRequest(conv.workCwd, run);
      audit({ kind: "chat.undone", repo: conv.workCwd, title: conv.title, runId: run, restored: res.restored.length, kept: res.kept.length });
      return res;
    });
  });

  ipcMain.handle(IPC.chatSessionChanges, async (event, id: unknown): Promise<SessionChanges | null> => {
    trusted(event);
    const conv = conversationOf(id);
    const ws = conv.state === "active" ? conv.workspace : undefined;
    if (ws) {
      const count = async (args: string[]) => {
        const r = await git(ws.path, args).catch(() => null);
        return r && r.code === 0 ? Number(r.stdout.trim()) || 0 : null;
      };
      const [changes, status, commits, remote] = await Promise.all([
        changesSince(ws.path, ws.baseCommit).catch(() => null),
        git(ws.path, ["status", "--porcelain"]).catch(() => null),
        count(["rev-list", "--count", `${ws.baseCommit}..HEAD`]),
        git(ws.path, ["rev-parse", "--verify", "-q", `refs/remotes/origin/${ws.branch}`]).catch(() => null),
      ]);
      const unpushed = remote?.code === 0 ? await count(["rev-list", "--count", `refs/remotes/origin/${ws.branch}..HEAD`]) : null;
      const uncommitted = status?.code === 0 ? status.stdout.split("\n").filter(Boolean).length : 0;
      return { changes, branch: ws.branch, uncommitted, commits: commits ?? 0, unpushed };
    }
    // Direto na pasta: desde a foto de antes do primeiro pedido desta sessão.
    const base = await sessionBase(conv);
    if (!base) return null;
    return { changes: await changesSince(conv.workCwd, base).catch(() => null), branch: null, uncommitted: 0, commits: 0, unpushed: null };
  });

  // O modo Código: a lista de arquivos da pasta da sessão, um arquivo (antes e agora) e salvar o que você editou.
  ipcMain.handle(IPC.codeFiles, async (event, id: unknown): Promise<string[]> => {
    trusted(event);
    return listProjectFiles(conversationOf(id).workCwd);
  });

  ipcMain.handle(IPC.codeFile, async (event, id: unknown, path: unknown): Promise<SessionFile> => {
    trusted(event);
    const conv = conversationOf(id);
    return readSessionFile(conv.workCwd, await sessionBase(conv), path);
  });

  ipcMain.handle(IPC.codeSave, async (event, id: unknown, path: unknown, text: unknown, expected: unknown): Promise<void> => {
    trusted(event);
    const conv = conversationOf(id);
    if (conv.state !== "active") throw new Error("esta sessão já terminou");
    // Um de cada vez na pasta: com o time trabalhando, o arquivo pode mudar debaixo de você.
    if (activeOfConversation(conv.id)) throw new Error("o time está trabalhando nesta pasta: pare o pedido para editar");
    if (conv.review) throw new Error("numa revisão o código é de outra pessoa: peça a mudança ao time");
    const rel = await exclusive(`code:${conv.id}`, () => writeSessionFile(conv.workCwd, path, text, expected));
    noteUserEdit(conv.id, rel);
  });

  ipcMain.handle(IPC.chatCommit, async (event, id: unknown, message: unknown): Promise<boolean> => {
    trusted(event);
    const msg = typeof message === "string" ? message.trim().slice(0, 4000) : "";
    if (!msg) throw new Error("escreva a mensagem do commit");
    return exclusive(`chat:${String(id)}`, async () => {
      const { conv, info } = conversationWorkspace(id);
      const done = await commitAll(info.path, msg);
      if (done) audit({ kind: "chat.commit", repo: info.repo, title: conv.title, branch: info.branch, message: msg.split("\n")[0]!.slice(0, 200) });
      return done;
    });
  });

  ipcMain.handle(IPC.chatPullRequest, async (event, id: unknown): Promise<{ url: string }> => {
    trusted(event);
    return exclusive(`chat:${String(id)}`, async () => {
      const { conv, info } = conversationWorkspace(id);
      if (reviewTargetOf(conv)) throw new Error("uma sessão de revisão não abre outro PR: publique a revisão no PR original.");
      await commitAll(info.path, "malha: trabalho da conversa").catch(() => undefined);
      const head = await git(info.repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
      const base = head.code === 0 ? head.stdout.trim() : "";
      if (!base || base === "HEAD") throw new Error("o repositório não está numa branch: escolha a branch base no git e tente de novo");
      const asks = getStore()
        .listMessages(conv.id)
        .filter((m) => m.role === "user")
        .map((m) => `- ${m.text.split("\n")[0]!.slice(0, 300)}`);
      const body = [`Feito pelo time do Malha na conversa "${conv.title}".`, "", "## Pedidos", ...asks].join("\n");
      const pr = await createPullRequest({ repo: info.repo, branch: info.branch, base, title: conv.title.slice(0, 200), body: body.slice(0, 60_000) });
      audit({ kind: "pr", repo: info.repo, url: pr.url, title: conv.title, branch: info.branch, base });
      return pr;
    });
  });

  /** A conversa com worktree e o PR dela (mesmo terminada a conversa não: o worktree some ao integrar ou descartar). */
  ipcMain.handle(IPC.chatPrStatus, async (event, id: unknown): Promise<PrStatus | null> => {
    trusted(event);
    const conv = conversationOf(id);
    if (!conv.workspace) return null;
    return pullRequestStatus(conv.workspace.repo, conv.workspace.branch);
  });

  ipcMain.handle(IPC.chatPrFeedback, async (event, id: unknown): Promise<string> => {
    trusted(event);
    const conv = conversationOf(id);
    if (!conv.workspace) throw new Error("esta conversa não tem pull request");
    const status = await pullRequestStatus(conv.workspace.repo, conv.workspace.branch);
    if (!status) throw new Error("esta conversa ainda não tem pull request");
    const logs: Record<string, string> = {};
    for (const c of status.checks.filter((x) => x.state === "fail").slice(0, 5)) {
      const run = actionsRunId(c.link);
      if (run) logs[c.name] = await failedRunLog(conv.workspace.repo, run).catch(() => "");
    }
    return prFeedbackTask(status, logs);
  });

  ipcMain.handle(IPC.chatPrPush, async (event, id: unknown) => {
    trusted(event);
    return exclusive(`chat:${String(id)}`, async () => {
      const { info } = conversationWorkspace(id);
      await commitAll(info.path, "malha: trabalho da conversa").catch(() => undefined);
      const push = await git(info.repo, ["push", "origin", `${info.branch}:${info.branch}`]);
      if (push.code !== 0) throw new Error(`não deu para enviar a branch: ${(push.stderr || push.stdout).trim()}`);
    });
  });

  ipcMain.handle(IPC.chatReveal, async (event, id: unknown) => {
    trusted(event);
    const err = await shell.openPath(conversationOf(id).workCwd);
    if (err) throw new Error(err);
  });

}

/** Depois do pedido: confere o projeto (se ele mudou arquivos) e atualiza o recibo da resposta. */
async function checkAfter(a: {
  win: BrowserWindow;
  conversationId: string;
  seq: number;
  cwd: string;
  isolated: boolean;
  runId: string;
  restorable: boolean;
  photo: Promise<unknown>;
  receipt: RequestReceipt;
  checks: ReceiptCheckKind[];
  before: ReturnType<typeof lastResults>;
}): Promise<void> {
  const ctl = new AbortController();
  checking.set(a.conversationId, ctl);
  let final: RequestReceipt = { durationMs: a.receipt.durationMs };
  try {
    await a.photo;
    // Num repositório git dá para saber se o pedido mudou algo; uma pergunta não precisa de testes.
    const changed = a.restorable ? !!(await requestChanges(a.cwd, a.runId).catch(() => null))?.changes : true;
    if (changed && !ctl.signal.aborted) {
      // A cópia própria (worktree) não tem node_modules: as conferências falhariam por isso, não pelo pedido.
      const noDeps = a.isolated && existsSync(join(a.cwd, "package.json")) && !existsSync(join(a.cwd, "node_modules"));
      const checks = noDeps
        ? a.checks.map((kind) => ({ kind, command: null, ok: null, before: a.before[kind] ?? null, durationMs: 0, skipped: "a cópia da conversa (worktree) não tem as dependências instaladas" }))
        : await runReceiptChecks(a.cwd, a.checks, a.before, ctl.signal);
      final = { durationMs: a.receipt.durationMs, checks };
    }
  } catch {
    final = { durationMs: a.receipt.durationMs };
  } finally {
    if (checking.get(a.conversationId) === ctl) checking.delete(a.conversationId);
  }
  try {
    getStore().setMessageReceipt(a.conversationId, a.seq, final as unknown as Record<string, unknown>);
  } catch {
    return; // a conversa foi apagada
  }
  if (!a.win.isDestroyed()) a.win.webContents.send(IPC.chatReceipt, { conversationId: a.conversationId, seq: a.seq, receipt: final } satisfies ReceiptEvent);
}
