import { randomUUID } from "node:crypto";
import { BrowserWindow, ipcMain } from "electron";
import { createRunWorktree, discardRunWorktree, gitIsolation, gitWorkspace, reconstructRunState, runGraph, type AgentRunner, type EventSink, type GateDecision, type GateRequest, type PermissionRequest, type QuestionAnswers, type QuestionRequest, type ResumeState, type FileRef, type RunEvent, type RunOptions, type RunResult, type WorkspaceInfo } from "@malha/engine";
import { isConversation } from "@malha/conversation";
import type { Graph } from "@malha/graph-schema";
import { checkAttachments } from "../attachments";
import { MAPPER_GRAPH_ID, projectOfPath, withProjectMemory } from "../projects";
import { withLessons, type Lesson } from "../../shared/lessons";
import { notchAskResolved, notchForward } from "../notch";
import { IPC, type PermissionAnswer, type PermissionPrompt, type QuestionPrompt, type ResumeRunArgs, type RunSummary, type StartRunArgs, type ActiveRunInfo, type Project, type AskResolved, type RunDraft } from "../../shared/api";
import { type ActiveRun, actives, assertCapacity, assertDirectory, assertFolderFree, attachmentsRoot, formatError, getSettings, getStore, mainWindowOf, parseGraphArg, trusted, withAgents, worktreeRoot } from "./context";
import { makeRunner } from "./runners";

// Execuções: começar, retomar, parar, histórico, aprovações e permissões.

/** Quem mais acompanha os pedidos de permissão além da janela e do entalhe (o Telegram). */
export const askHooks: {
  permission: ((prompt: PermissionPrompt, who: string | undefined) => void) | null;
  resolved: ((r: AskResolved) => void) | null;
} = { permission: null, resolved: null };

/** Quem acompanha as execuções fora da janela (a bandeja): a lista de ativas mudou e uma execução terminou. */
export const runHooks: {
  actives: ((list: ActiveRunInfo[]) => void) | null;
  finished: ((info: { runId: string; name: string; graphId: string; conversationId?: string; status: string }) => void) | null;
} = { actives: null, finished: null };

function runFinished(run: ActiveRun, status: string) {
  try {
    runHooks.finished?.({ runId: run.runId, name: run.name, graphId: run.graph.id, status, ...(run.conversationId ? { conversationId: run.conversationId } : {}) });
  } catch (err) {
    console.error("[malha] aviso de fim da execução:", err);
  }
}

interface LaunchParams {
  runner: AgentRunner;
  graph: Graph;
  task: string;
  cwd: string;
  runId: string;
  resume?: ResumeState;
  /** Presente quando a run roda num worktree próprio. */
  workspace?: WorkspaceInfo;
  /** Pedido de uma conversa: o worktree é o da conversa (commits por etapa, sem integrar por run). */
  conversationId?: string;
  isolated?: boolean;
  memoryFor?: RunOptions["memoryFor"];
  /** Recados da pessoa para os agentes (conversa). */
  inbox?: RunOptions["inbox"];
  attachments?: FileRef[];
  filePath?: string;
  /** Chamado quando a run termina (bem ou mal), antes de a execução deixar de ser a ativa. */
  onDone?: (result: RunResult | undefined) => void;
}

/** Dispara a execução em segundo plano; os eventos seguem para a janela e para o histórico. */
/** O projeto da pasta, se houver (a memória dele vai para os agentes). */
function projectOfCwd(cwd: string): Project | undefined {
  try {
    return projectOfPath(getStore().listProjects<Project>(), cwd);
  } catch {
    return undefined;
  }
}

export function launch(win: BrowserWindow, p: LaunchParams): void {
  assertCapacity();
  assertFolderFree(p.cwd, p.conversationId);
  // O pipeline como veio (sem memória nem lições coladas), para mostrar e salvar
  const original = p.graph;
  // Dentro da pasta de um projeto, cada agente recebe a memória dele (menos o próprio mapeador, que a escreve)
  const project = p.graph.id === MAPPER_GRAPH_ID ? undefined : projectOfCwd(p.cwd);
  if (project?.memory) p = { ...p, graph: withProjectMemory(p.graph, project) };
  // Cada agente recebe as lições dele (o que você já corrigiu antes)
  if (p.graph.id !== MAPPER_GRAPH_ID) {
    const db = getStore();
    p = { ...p, graph: withLessons(p.graph, (key) => db.listLessons<Lesson>(key)) };
  }
  const run: ActiveRun = {
    runId: p.runId,
    abort: new AbortController(),
    gates: new Map(),
    permissions: new Map(),
    questions: new Map(),
    alwaysAllowed: new Set(),
    ...(p.conversationId ? { conversationId: p.conversationId } : {}),
    name: p.graph.name,
    graph: original,
    ...(p.filePath ? { filePath: p.filePath } : {}),
    task: p.task,
    cwd: p.cwd,
    startedAt: new Date().toISOString(),
    changed: () => sendActives(win),
  };
  actives.set(run.runId, run);
  sendActives(win);

  const send = (channel: string, payload: unknown) => {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
    // O entalhe acompanha o mesmo que a janela (andamento, aprovações e permissões)
    notchForward(channel, payload);
  };
  // A resposta aparecendo: no máximo um envio a cada 60 ms por agente, sempre com o texto mais novo. Quando o passo
  // termina (o evento completo), o rascunho pendente é descartado para não voltar depois dele.
  const drafts = new Map<string, { draft: RunDraft; timer: ReturnType<typeof setTimeout> }>();
  const dropDraft = (nodeId: string) => {
    const d = drafts.get(nodeId);
    if (d) clearTimeout(d.timer);
    drafts.delete(nodeId);
  };
  const onDraft = (draft: RunDraft) => {
    const cur = drafts.get(draft.nodeId);
    if (cur) {
      cur.draft = draft;
      return;
    }
    const slot = {
      draft,
      timer: setTimeout(() => {
        drafts.delete(draft.nodeId);
        if (!win.isDestroyed()) win.webContents.send(IPC.runDraft, slot.draft);
      }, 60),
    };
    drafts.set(draft.nodeId, slot);
  };
  const sink: EventSink = {
    emit(e: RunEvent) {
      if ("nodeId" in e && (e.type === "node.progress" || e.type === "node.finished")) dropDraft(e.nodeId);
      // Falha ao gravar histórico não pode derrubar a execução nem calar a UI.
      try {
        getStore().emit(e);
      } catch (err) {
        console.error("[malha] falha ao gravar evento:", err);
      }
      send(IPC.runEvent, e);
    },
  };

  const done = runGraph({
    graph: p.graph,
    task: p.task,
    cwd: p.cwd,
    runId: p.runId,
    resume: p.resume,
    ...(p.attachments?.length ? { attachments: p.attachments } : {}),
    runner: p.runner,
    // Run isolada: cada nó vira um commit e cada ramo de fork ganha o seu worktree. O rastreio de
    // mudanças precisa olhar a pasta de cada ramo, então recebe uma função em vez de uma pasta fixa.
    workspace: (dir) => gitWorkspace(dir),
    isolation: p.workspace || p.isolated ? gitIsolation : undefined,
    workspaceInfo: p.workspace,
    memoryFor: p.memoryFor,
    ...(p.inbox ? { inbox: p.inbox } : {}),
    onDraft,
    // A verificação "SonarQube" usa o servidor e o token das Configurações.
    sonar: getSettings().sonarServer(),
    sink,
    signal: run.abort.signal,
    gate: (req: GateRequest, signal) =>
      new Promise<GateDecision>((resolveGate, rejectGate) => {
        // O aviso de cancelamento sai quando a decisão chega: a run inteira usa o mesmo sinal, e cada portão
        // deixaria um aviso pendurado nele até o fim.
        const onAbort = () => rejectGate(new Error("execução cancelada"));
        signal?.addEventListener("abort", onAbort, { once: true });
        run.gates.set(req.nodeId, {
          resolve: (d) => {
            signal?.removeEventListener("abort", onAbort);
            resolveGate(d);
          },
          reject: (e) => {
            signal?.removeEventListener("abort", onAbort);
            rejectGate(e);
          },
        });
        send(IPC.runGate, req);
        run.changed?.();
      }),
    // Perguntas de múltipla escolha: só a janela responde (o entalhe mostra que a execução espera você).
    question: (req: QuestionRequest, signal) =>
      new Promise<QuestionAnswers | null>((resolveQuestion, rejectQuestion) => {
        const requestId = randomUUID();
        const onAbort = () => {
          run.questions.delete(requestId);
          run.changed?.();
          rejectQuestion(new Error("execução cancelada"));
        };
        run.questions.set(requestId, (answers) => {
          signal?.removeEventListener("abort", onAbort);
          resolveQuestion(answers);
        });
        signal?.addEventListener("abort", onAbort, { once: true });
        const prompt: QuestionPrompt = { runId: run.runId, requestId, nodeId: req.nodeId, questions: req.questions, ...(req.branch ? { branch: req.branch } : {}) };
        if (!win.isDestroyed()) win.webContents.send(IPC.runQuestion, prompt);
        run.changed?.();
        if (!win.isDestroyed() && !win.isFocused()) win.flashFrame(true);
      }),
    permission: (req: PermissionRequest, signal) => {
      const key = `${req.tool}
${req.detail}`;
      if (run.alwaysAllowed.has(key)) return Promise.resolve({ allow: true });
      return new Promise((resolvePermission, rejectPermission) => {
        const requestId = randomUUID();
        const onAbort = () => {
          run.permissions.delete(requestId);
          run.changed?.();
          rejectPermission(new Error("execução cancelada"));
        };
        run.permissions.set(requestId, (answer) => {
          signal?.removeEventListener("abort", onAbort);
          if (answer.allow && answer.always) run.alwaysAllowed.add(key);
          resolvePermission({ allow: answer.allow });
        });
        signal?.addEventListener("abort", onAbort, { once: true });
        const prompt: PermissionPrompt = { runId: run.runId, requestId, nodeId: req.nodeId, tool: req.tool, detail: req.detail, ...(req.branch ? { branch: req.branch } : {}) };
        send(IPC.runPermission, prompt);
        run.changed?.();
        try {
          askHooks.permission?.(prompt, p.graph.nodes.find((n) => n.id === req.nodeId)?.label);
        } catch (err) {
          console.error("[malha] aviso de permissão:", err);
        }
        // A run fica parada esperando: chama a atenção se a janela estiver em segundo plano.
        if (!win.isDestroyed() && !win.isFocused()) win.flashFrame(true);
      });
    },
  })
    .then((result) => {
      runFinished(run, result.status);
      try {
        p.onDone?.(result);
      } catch (err) {
        console.error("[malha] falha ao concluir o pedido:", err);
      }
    })
    .catch((err: unknown) => {
      runFinished(run, "failed");
      try {
        p.onDone?.(undefined);
      } catch {
        // o aviso abaixo é o que importa
      }
      // Erro fora do previsto pelo engine (ex.: sink): avisa a UI para ela não ficar "executando" para sempre
      // e grava no histórico (senão a run aparece como "interrompida" e a mensagem do erro se perde).
      let seq = Number.MAX_SAFE_INTEGER;
      try {
        seq = (getStore().getEvents(p.runId).at(-1)?.seq ?? 0) + 1;
      } catch {
        // sem histórico: a UI recebe mesmo assim
      }
      const failed: RunEvent = {
        type: "run.finished",
        status: "failed",
        reason: "node_error",
        message: formatError(err),
        costUsd: 0,
        runId: p.runId,
        seq,
        ts: new Date().toISOString(),
      };
      try {
        if (seq !== Number.MAX_SAFE_INTEGER) getStore().emit(failed);
      } catch (e) {
        console.error("[malha] falha ao gravar o fim da execução:", e);
      }
      send(IPC.runEvent, failed);
    })
    .finally(() => {
      actives.delete(run.runId);
      running.delete(done);
      sendActives(win);
    });
  running.add(done);
}

/** As execuções em andamento (as promessas), para o app esperar elas gravarem o fim antes de fechar. */
export const running = new Set<Promise<void>>();

/** O que está rodando agora, para o painel de Atividades. */
export function activeList(): ActiveRunInfo[] {
  return [...actives.values()].map((r) => ({
    runId: r.runId,
    graphId: r.graph.id,
    name: r.name,
    labels: Object.fromEntries(r.graph.nodes.map((n) => [n.id, ("label" in n && typeof n.label === "string" && n.label) || n.id])),
    task: r.task,
    cwd: r.cwd,
    startedAt: r.startedAt,
    waiting: r.gates.size + r.permissions.size + r.questions.size,
    ...(r.conversationId ? { conversationId: r.conversationId } : {}),
    ...(r.filePath ? { filePath: r.filePath } : {}),
  }));
}

function sendActives(win: BrowserWindow): void {
  const list = activeList();
  if (!win.isDestroyed()) win.webContents.send(IPC.runActiveChanged, list);
  notchForward(IPC.runActiveChanged, list);
  try {
    runHooks.actives?.(list);
  } catch (err) {
    console.error("[malha] bandeja:", err);
  }
}

/** As execuções em andamento (o entalhe pede ao abrir). */
export const activeRuns = (): ActiveRunInfo[] => activeList();

/** Avisa as duas telas (janela e entalhe) que um pedido foi respondido, para ele sumir das duas. */
function askResolved(r: AskResolved) {
  const win = mainWindowOf();
  if (win && !win.isDestroyed()) win.webContents.send(IPC.askResolved, r);
  notchAskResolved(r);
  askHooks.resolved?.(r);
}

/** Responde a uma aprovação que está esperando (da janela ou do entalhe). */
export function respondGate(runId: unknown, nodeId: unknown, decision: GateDecision): void {
  if (typeof decision?.approved !== "boolean") throw new Error("decisão inválida");
  // Resposta que não corresponde a um gate pendente: erro explícito, para a UI não ficar esperando em silêncio.
  const run = typeof runId === "string" ? actives.get(runId) : undefined;
  const gate = run && typeof nodeId === "string" ? run.gates.get(nodeId) : undefined;
  if (!run || !gate) throw new Error("nenhum gate aguardando essa decisão");
  run.gates.delete(nodeId as string);
  run.changed?.();
  gate.resolve({
    approved: decision.approved,
    comment: typeof decision.comment === "string" ? decision.comment : undefined,
    ...(decision.rework === true ? { rework: true } : {}),
  });
  askResolved({ runId: run.runId, kind: "gate", id: nodeId as string });
}

/** Responde a um pedido de permissão que está esperando (da janela ou do entalhe). */
export function respondPermission(runId: unknown, requestId: unknown, answer: PermissionAnswer): void {
  if (typeof answer?.allow !== "boolean") throw new Error("resposta inválida");
  const run = typeof runId === "string" ? actives.get(runId) : undefined;
  const pending = run && typeof requestId === "string" ? run.permissions.get(requestId) : undefined;
  if (!run || !pending) throw new Error("nenhum pedido de permissão aguardando essa resposta");
  run.permissions.delete(requestId as string);
  run.changed?.();
  pending({ allow: answer.allow, always: answer.always === true });
  askResolved({ runId: run.runId, kind: "permission", id: requestId as string });
}

/** Responde às perguntas de um agente (null = pulou). Só texto, e com tamanho de resposta. */
export function respondQuestion(runId: unknown, requestId: unknown, answers: unknown): void {
  const run = typeof runId === "string" ? actives.get(runId) : undefined;
  const pending = run && typeof requestId === "string" ? run.questions.get(requestId) : undefined;
  if (!run || !pending) throw new Error("nenhuma pergunta aguardando essa resposta");
  let clean: Record<string, string> | null = null;
  if (answers !== null) {
    if (!answers || typeof answers !== "object" || Array.isArray(answers)) throw new Error("resposta inválida");
    const entries = Object.entries(answers as Record<string, unknown>).slice(0, 4);
    if (entries.some(([, v]) => typeof v !== "string")) throw new Error("resposta inválida");
    clean = Object.fromEntries(entries.map(([k, v]) => [k.slice(0, 400), (v as string).trim().slice(0, 2000)]).filter(([, v]) => v));
  }
  run.questions.delete(requestId as string);
  run.changed?.();
  pending(clean && Object.keys(clean).length ? clean : null);
  askResolved({ runId: run.runId, kind: "question", id: requestId as string });
}

export const isRunActive = () => actives.size > 0;

/** Cancela todas as runs vivas (ao fechar a janela ou sair do app). */
export function abortActiveRun(): void {
  for (const r of actives.values()) r.abort.abort();
}

/** Para todas as execuções e espera elas gravarem o fim (no máximo `timeoutMs`). */
export async function stopAllRuns(timeoutMs: number): Promise<void> {
  abortActiveRun();
  if (!running.size) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([Promise.allSettled([...running]), new Promise<void>((r) => (timer = setTimeout(r, timeoutMs)))]);
  clearTimeout(timer);
}

export function registerRuns(): void {
  ipcMain.handle(IPC.runStart, async (event, args: StartRunArgs): Promise<{ runId: string }> => {
    const win = trusted(event);
    assertCapacity();

    const graph = withAgents(parseGraphArg(args?.graph));
    if (isConversation(graph)) throw new Error("este pipeline é uma conversa: escreva o pedido no chat");
    if (typeof args.task !== "string" || !args.task.trim()) throw new Error("informe a tarefa");
    await assertDirectory(args.cwd);
    const runner = makeRunner(graph, args.model); // falha cedo (ex.: sem API key), antes de criar worktree
    const attachments = await checkAttachments(attachmentsRoot(), args.attachments);

    const runId = randomUUID();
    let cwd = args.cwd;
    let workspace: WorkspaceInfo | undefined;
    if (args.isolate) {
      try {
        workspace = await createRunWorktree({ cwd: args.cwd, root: worktreeRoot(), runId });
      } catch (err) {
        throw new Error(`não foi possível isolar a run: ${formatError(err)} (desmarque "isolar" para rodar direto na pasta)`);
      }
      cwd = workspace.path;
    }
    const filePath = typeof args.filePath === "string" && args.filePath ? args.filePath : undefined;
    try {
      launch(win, { runner, graph, task: args.task, cwd, runId, workspace, attachments, ...(filePath ? { filePath } : {}) });
    } catch (err) {
      // Outra execução ocupou a vaga ou a pasta enquanto o worktree era criado: não deixa cópia órfã
      if (workspace) await discardRunWorktree(workspace).catch(() => undefined);
      throw err;
    }
    return { runId };
  });

  ipcMain.handle(IPC.runResume, async (event, args: ResumeRunArgs): Promise<{ runId: string }> => {
    const win = trusted(event);
    assertCapacity();

    const graph = withAgents(parseGraphArg(args?.graph));
    const db = getStore();
    const row = typeof args.runId === "string" ? db.getRun(args.runId) : undefined;
    if (!row) throw new Error("run não encontrada no histórico");
    if (row.graphId !== graph.id) {
      throw new Error(`a run é do pipeline "${row.graphId}", mas o aberto no editor é "${graph.id}"`);
    }
    const events = db.getEvents(row.id);
    const check = reconstructRunState(graph, events);
    if (!check.ok) throw new Error(`não dá para retomar: ${check.reason}`);
    await assertDirectory(check.state.cwd);
    const runner = makeRunner(graph, args.model);

    launch(win, {
      runner,
      graph,
      task: check.state.task,
      cwd: check.state.cwd,
      runId: row.id,
      resume: check.state,
      workspace: check.state.workspace,
      // Os anexos de quando começou (ainda na pasta de anexos do app).
      attachments: await checkAttachments(attachmentsRoot(), events.find((e) => e.type === "run.started")?.attachments).catch(() => []),
    });
    return { runId: row.id };
  });

  ipcMain.handle(IPC.historyList, (event): RunSummary[] => {
    trusted(event);
    return getStore()
      .listRuns(100)
      .map((r) => ({
        ...r,
        // "em andamento" no banco sem nada executando = o app fechou no meio dela.
        status: r.status === "running" && !actives.has(r.id) ? "interrupted" : r.status,
      }));
  });

  ipcMain.handle(IPC.historyEvents, (event, runId: string): RunEvent[] => {
    trusted(event);
    if (typeof runId !== "string") throw new Error("runId inválido");
    return getStore().getEvents(runId);
  });

  ipcMain.handle(IPC.runActive, (event): ActiveRunInfo[] => (trusted(event), activeList()));

  ipcMain.handle(IPC.runGraph, (event, runId: string): Graph | null => (trusted(event), actives.get(runId)?.graph ?? null));

  ipcMain.handle(IPC.runCancel, (event, runId: string) => {
    trusted(event);
    actives.get(runId)?.abort.abort();
  });

  ipcMain.handle(IPC.gateRespond, (event, runId: string, nodeId: string, decision: GateDecision) => {
    trusted(event);
    respondGate(runId, nodeId, decision);
  });

  ipcMain.handle(IPC.permissionRespond, (event, runId: unknown, requestId: unknown, answer: PermissionAnswer) => {
    trusted(event);
    respondPermission(runId, requestId, answer);
  });

  ipcMain.handle(IPC.questionRespond, (event, runId: unknown, requestId: unknown, answers: unknown) => {
    trusted(event);
    respondQuestion(runId, requestId, answers);
  });
}
