import { agentTrailers } from "./review.js";
import { randomUUID } from "node:crypto";
import { isReviewEdgeId, type Graph, type GraphNode } from "@malha/graph-schema";
import { checkLine, summarizeChecks } from "./check-report.js";
import { baselineItems, checkLabel, runCheck } from "./checks.js";
import { callResultText, callToolName, coordinatorNode, describeCallee, mergeChanges } from "./calls.js";
import { runCommand } from "./command.js";
import { git } from "./git.js";
import { createHash } from "node:crypto";
import { resolveSonarServer, sonarBriefing, type SonarServer } from "./sonarqube.js";
import { pickEdge } from "./conditions.js";
import { expandReviews } from "./review-loop.js";
import { forkOutput } from "./replay.js";
import type {
  GateDecision,
  AgentDraft,
  AgentRunner,
  AgentTool,
  BranchIsolation,
  CheckResult,
  BranchWorkspace,
  EventSink,
  FailureReason,
  GateHandler,
  PermissionHandler,
  QuestionHandler,
  AgentQuestion,
  NodeChanges,
  ResumeState,
  RunEvent,
  RunEventBody,
  RunResult,
  RunStatus,
  WorkspaceInfo,
  WorkspaceTracker,
  FileRef,
  TokenUsage,
  AgentRunRequest,
  AgentRunResult,
  FollowUps,
} from "./types.js";
import { outputFiles } from "./files.js";
import { handoffSection } from "./handoff.js";

export interface RunOptions {
  graph: Graph;
  task: string;
  /** Diretório onde os agentes e comandos trabalham (num worktree próprio quando a run é isolada). */
  cwd: string;
  runner: AgentRunner;
  /** Arquivos e imagens que vêm com a tarefa: todo agente da run os recebe. */
  attachments?: FileRef[];
  sink?: EventSink;
  gate?: GateHandler;
  /** Responde quando um agente com `permissionMode: "manual"` pede para usar algo não liberado. Sem isto, é negado. */
  permission?: PermissionHandler;
  /** Responde às perguntas de múltipla escolha de um agente. Sem isto, os agentes não perguntam no meio. */
  question?: QuestionHandler;
  signal?: AbortSignal;
  runId?: string;
  /**
   * Calcula o que cada nó agente/comando mudou nos arquivos. Sem isto, nada é rastreado.
   * Uma função recebe a pasta de cada cursor (necessário quando os ramos têm worktrees próprios).
   */
  workspace?: WorkspaceTracker | ((cwd: string) => WorkspaceTracker | undefined);
  /**
   * Isolamento por git: grava commits a cada nó e dá a cada ramo de um fork (com `isolate`) um worktree
   * próprio, mesclado de volta no join. Sem isto, os ramos de um fork dividem a mesma pasta.
   */
  isolation?: BranchIsolation;
  /** Registrado no `run.started` para a UI poder integrar/descartar o worktree depois. */
  workspaceInfo?: WorkspaceInfo;
  /** Servidor do SonarQube para a verificação "SonarQube" (sem isto, SONAR_HOST_URL/SONAR_TOKEN do ambiente). */
  sonar?: SonarServer;
  /**
   * Memória dos agentes entre execuções (o modo conversa): para cada nó que lembra, a sessão a continuar e onde
   * guardar a nova. Sem isto (o modo pipeline), cada visita começa do zero, como sempre.
   */
  memoryFor?: (nodeId: string) => { resume?: string; save(sessionId: string): void } | undefined;
  /** Continua uma run interrompida (veja `reconstructRunState`) em vez de começar do zero. */
  resume?: ResumeState;
  /**
   * Recados da pessoa para um agente (o modo conversa): entram no pedido dele quando ele começa; se chegarem
   * enquanto ele trabalha, ele volta assim que terminar o passo e continua com o recado.
   */
  inbox?: AgentInbox;
  /** A resposta de um agente aparecendo enquanto ele escreve (passageiro: não vai para o histórico). */
  onDraft?: (d: { runId: string; nodeId: string; visit: number } & AgentDraft) => void;
}

export interface AgentInbox {
  /** Tira (e devolve) os recados que esperam este agente. */
  take(nodeId: string): string[];
  has(nodeId: string): boolean;
  /**
   * Avisa quando chega recado para o agente. Com isto, o agente principal (fora de chamadas) recebe o recado no meio
   * do trabalho, se o runner souber (veja `FollowUps`).
   */
  subscribe?(nodeId: string, listener: () => void): () => void;
}

class NodeError extends Error {}

/** Falha ao tirar a "foto" (git ausente, repositório corrompido…) nunca deve derrubar a run. */
const safeSnapshot = (w: WorkspaceTracker) => w.snapshot().catch(() => null);

/** O pedido que fica no histórico para quem quer ver o que o agente recebeu. */
export const MAX_INPUT_CHARS = 60_000;

/** Monta o prompt de um nó agente: a tarefa, os anexos e a saída do nó que o alimentou. */
export function buildAgentPrompt(task: string, prevId: string | undefined, prevOutput: unknown, attachments: FileRef[] = [], extra: string[] = []): string {
  const parts = [`# Tarefa\n${task}`];
  if (attachments.length) {
    const list = attachments.map((a) => `- ${a.path}${a.kind === "image" ? " (imagem)" : ""}`).join("\n");
    parts.push(`# Anexos\nVieram com a tarefa. Abra os que precisar com a ferramenta de leitura de arquivos:\n${list}`);
  }
  if (prevId !== undefined && prevOutput !== undefined) {
    // Enxuta: texto como texto, comando com começo e fim, o resto em JSON compacto (veja handoff.ts)
    parts.push(handoffSection(prevId, prevOutput));
  }
  parts.push(...extra);
  return parts.join("\n\n");
}

/**
 * A volta a uma etapa que já trabalhou nesta execução (laço de verificação, revisão, aprovação devolvida): a sessão
 * dela continua, então a tarefa e os anexos já estão na conversa. Vai só o que mudou.
 */
/** Quanto da mensagem da pessoa vai para um agente chamado por outro. */
export const CALLED_TASK_MAX = 1500;

export function buildContinuationPrompt(prevId: string | undefined, prevOutput: unknown, extra: string[] = []): string {
  const parts = ["# De volta a esta etapa\nVocê já trabalhou nesta tarefa nesta mesma conversa. Continue de onde parou, a partir do que voltou para você:"];
  if (prevId !== undefined && prevOutput !== undefined) parts.push(handoffSection(prevId, prevOutput));
  parts.push(...extra);
  return parts.join("\n\n");
}

/**
 * As etapas de agente que podem rodar mais de uma vez na mesma execução: as que estão num laço do grafo e as que pedem
 * aprovação (reprovar com um pedido devolve a etapa). Só elas guardam a sessão para continuar dela.
 */
export function revisitableAgents(graph: Pick<Graph, "nodes" | "edges">): Set<string> {
  const next = new Map<string, string[]>();
  // Voltar ao chat encerra o pedido (não é uma nova visita): essas ligações não fecham laço
  const chats = new Set(graph.nodes.filter((n) => n.type === "chat").map((n) => n.id));
  for (const e of graph.edges) if (!chats.has(e.to)) next.set(e.from, [...(next.get(e.from) ?? []), e.to]);
  const reaches = (from: string, target: string) => {
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length) {
      const id = stack.pop()!;
      if (id === target) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(...(next.get(id) ?? []));
    }
    return false;
  };
  const out = new Set<string>();
  for (const n of graph.nodes) {
    if (n.type !== "agent") continue;
    if (n.approval || (next.get(n.id) ?? []).some((to) => reaches(to, n.id))) out.add(n.id);
  }
  return out;
}

/** Um "cursor" de execução: a linha principal ("main") ou um ramo de fork. */
interface Token {
  id: string;
  current: string;
  prevId?: string;
  prevOutput?: unknown;
  cwd: string;
  /** Forks em que o cursor está (o último é o mais interno). */
  groups: string[];
  /** Cursor de uma chamada ("pode chamar"): quem está esperando (a pilha) e para quem devolver o resultado. */
  call?: { stack: string[]; done: (r: CallOutcome) => void };
}

type CallOutcome = { ok: true; output: unknown } | { ok: false; message: string };

/** Os ramos de um fork. O cursor que abriu o fork fica parado (`parent`) até todos se resolverem. */
interface Group {
  id: string;
  forkNode: string;
  isolated: boolean;
  parent: Pick<Token, "id" | "cwd" | "groups">;
  branches: Array<{ id: string; to: string; ws?: BranchWorkspace }>;
  settled: Set<string>;
  arrived: Map<string, { from?: string }>;
  failed: Map<string, { reason: FailureReason; message: string }>;
  joinNode?: string;
}

/**
 * Registro indexado por id de nó, sem protótipo: um id "__proto__" ou "constructor" vira uma chave comum em vez
 * de mexer no Object.prototype (com `{}`, o contador de visitas desse nó nunca subiria e o limite não valeria).
 */
export function idRecord<T>(init?: Record<string, T>): Record<string, T> {
  return Object.assign(Object.create(null) as Record<string, T>, init);
}

/**
 * Executa o grafo. A linha principal anda um nó por vez; um nó `fork` abre ramos que correm em paralelo
 * (cada um é um cursor com seu próprio caminho) e um `join` espera todos se resolverem. Falha num ramo
 * é isolada: os irmãos continuam e o join recebe a falha como dado. Falha fora de um fork encerra a run.
 */
export async function runGraph(opts: RunOptions): Promise<RunResult> {
  const { task, cwd, runner, isolation } = opts;
  const attachments = opts.attachments ?? [];
  // Quem tem os agentes salvos (o app) troca a referência antes de rodar. Sem isso, faltariam o propósito, a assinatura e o modo.
  const unresolved = opts.graph.nodes.find((n) => n.type === "agent" && n.agentId);
  if (unresolved) throw new Error(`a etapa "${unresolved.label?.trim() || unresolved.id}" chama um agente salvo no app: rode este pipeline pelo Malha ou escolha "Agente avulso"`);
  // Ligações "pode chamar" não são caminhos do fluxo: viram ferramentas de quem está na origem.
  // Revisões com volta viram a saída estruturada do revisor e a ligação de volta para quem corrige.
  const graph = expandReviews({ ...opts.graph, edges: opts.graph.edges.filter((e) => e.kind !== "call") });
  const callEdges = opts.graph.edges.filter((e) => e.kind === "call");
  const runId = opts.runId ?? randomUUID();
  const nodes = new Map<string, GraphNode>(graph.nodes.map((n) => [n.id, n]));
  const resume = opts.resume;
  // Voltar a uma etapa continua a sessão dela (sem reler o repositório do zero): por pasta, porque cada worktree é
  // uma conversa diferente do Claude Code.
  const revisitable = revisitableAgents(graph);
  const loopSessions = new Map<string, string>();
  // SonarQube "analisar antes": a impressão da pasta na última análise. Igual, a análise não roda de novo (um Revisor
  // chamado duas vezes no mesmo pedido sem mudança no meio não espera nem gasta outra análise).
  const sonarAnalyzed = new Map<string, string>();
  // Agentes com memória que já trabalharam nesta execução: na volta, a sessão deles já tem a tarefa.
  const workedWithMemory = new Set<string>();

  // Sinal interno: junta o cancelamento do usuário com uma falha fatal (ex.: o histórico não grava).
  const ctl = new AbortController();
  const onAbort = () => ctl.abort();
  if (opts.signal?.aborted) ctl.abort();
  else opts.signal?.addEventListener("abort", onAbort, { once: true });

  let seq = resume?.lastSeq ?? 0;
  let costUsd = resume?.costUsd ?? 0;
  const outputs = idRecord<unknown>(resume?.outputs);
  const visits = idRecord<number>(resume?.visits);
  const groups = new Map<string, Group>();
  // Medição de antes das mudanças, por verificação (tipo + comando).
  const baseline = new Map<string, CheckResult>((resume?.baseline ?? []).map((r) => [r.key, r]));
  // Com branches no SonarQube, o depois das mudanças vai para um branch da run; o antes fica no principal.
  const sonarBranch = `malha-${runId.slice(0, 8)}`;
  let runFailure: { reason: FailureReason; message: string } | undefined;
  let fatal: unknown;
  let calls = 0;
  let handoffs = 0;

  /** Blocos que `fromId` pode chamar agora: nunca quem já está esperando na pilha (evita chamadas em círculo). */
  const callTargets = (fromId: string, token: Token): GraphNode[] => {
    const stack = token.call?.stack ?? [];
    const out: GraphNode[] = [];
    for (const e of callEdges) {
      if (e.from !== fromId || e.to === fromId || stack.includes(e.to)) continue;
      const n = nodes.get(e.to);
      if (n && !out.includes(n)) out.push(n);
    }
    return out;
  };

  // Eventos de cursores concorrentes saem do sink na ordem em que foram numerados.
  let chain: Promise<void> = Promise.resolve();
  const emit = (body: RunEventBody, token?: Pick<Token, "id">): Promise<void> => {
    const event = {
      ...body,
      runId,
      seq: ++seq,
      ts: new Date().toISOString(),
      ...(token && token.id !== "main" ? { branch: token.id } : {}),
    } as RunEvent;
    const p = chain.then(() => opts.sink?.emit(event));
    chain = p.then(
      () => undefined,
      () => undefined,
    );
    return p as Promise<void>;
  };

  // ── Rastreamento de mudanças por pasta ──────────────────────────────
  const trackers = new Map<string, WorkspaceTracker | undefined>();
  const trackerFor = (dir: string): WorkspaceTracker | undefined => {
    if (!trackers.has(dir)) {
      const w = opts.workspace;
      trackers.set(dir, typeof w === "function" ? w(dir) : dir === cwd ? w : undefined);
    }
    return trackers.get(dir);
  };
  // Vários nós na mesma pasta ao mesmo tempo (ramos sem worktree) misturariam os diffs: nesse caso não há diff.
  const busy = new Map<string, { active: number; epoch: number }>();

  // ── Ramos: resolução e junção ───────────────────────────────────────
  const live = new Set<Promise<void>>();
  const spawn = (fn: () => Promise<void>) => {
    const p: Promise<void> = fn()
      .catch((err) => {
        fatal ??= err;
        ctl.abort();
      })
      .finally(() => live.delete(p));
    live.add(p);
  };

  const groupOf = (token: Pick<Token, "groups">) => {
    const id = token.groups.at(-1);
    return id ? groups.get(id) : undefined;
  };

  /** Um ramo se resolveu (chegou ao join, terminou ou falhou); o último a se resolver libera o join. */
  const settle = (g: Group, branchId: string) => {
    g.settled.add(branchId);
    if (g.settled.size === g.branches.length) spawn(() => releaseGroup(g));
  };

  /** Encerra o cursor com falha. Dentro de um fork a falha é do ramo; fora, é da run. */
  const failToken = async (token: Token, reason: FailureReason, message: string) => {
    // Numa chamada, a falha volta como resultado para quem chamou, sem derrubar a run.
    if (token.call) return token.call.done({ ok: false, message });
    const g = groupOf(token);
    if (!g) {
      runFailure ??= { reason, message };
      return;
    }
    await emit({ type: "branch.failed", groupId: g.id, branchId: token.id, reason, message }, token);
    g.failed.set(token.id, { reason, message });
    settle(g, token.id);
  };

  /** Encerra o cursor sem falha (nó de fim ou fim das arestas). */
  const endToken = async (token: Token, output?: unknown) => {
    if (token.call) return token.call.done({ ok: true, output });
    const g = groupOf(token);
    if (!g) return;
    await emit({ type: "branch.ended", groupId: g.id, branchId: token.id }, token);
    settle(g, token.id);
  };

  const removeWorktrees = async (g: Group) => {
    if (!isolation) return;
    for (const b of g.branches) if (b.ws) await isolation.remove(b.ws).catch(() => undefined);
  };

  const arrive = async (token: Token, node: GraphNode, g: Group) => {
    if (g.joinNode && g.joinNode !== node.id) {
      await failToken(token, "node_error", `os ramos do fork "${g.forkNode}" chegaram a joins diferentes ("${g.joinNode}" e "${node.id}")`);
      return;
    }
    g.joinNode = node.id;
    await emit({ type: "join.arrived", nodeId: node.id, groupId: g.id, branchId: token.id, from: token.prevId }, token);
    g.arrived.set(token.id, { from: token.prevId });
    settle(g, token.id);
  };

  const releaseGroup = async (g: Group) => {
    groups.delete(g.id);
    const parent: Token = { id: g.parent.id, current: g.joinNode ?? g.forkNode, cwd: g.parent.cwd, groups: g.parent.groups };

    if (g.arrived.size === 0) {
      if (g.failed.size > 0) {
        // Nenhum ramo chegou ao join. Os worktrees ficam: retomar refaz os ramos que falharam.
        const why = [...g.failed].map(([id, f]) => `${g.branches.find((b) => b.id === id)?.to ?? id}: ${f.message}`).join("; ");
        await failToken(parent, "branch_failed", `todos os ramos do fork "${g.forkNode}" falharam (${why})`);
      } else {
        await removeWorktrees(g);
        await endToken(parent);
      }
      return;
    }

    const join = nodes.get(g.joinNode!)!;
    await emit({ type: "join.released", nodeId: join.id, groupId: g.id }, parent);

    const visit = (visits[join.id] = (visits[join.id] ?? 0) + 1);
    if (visit > graph.limits.maxVisitsPerNode) {
      await failToken(parent, "visit_limit", `nó "${join.id}" excedeu maxVisitsPerNode (${graph.limits.maxVisitsPerNode})`);
      return;
    }
    const startedAt = Date.now();
    await emit({ type: "node.started", nodeId: join.id, visit }, parent);

    const toOf = (id: string) => g.branches.find((b) => b.id === id)?.to ?? id;
    const failed = idRecord<{ reason: FailureReason; message: string }>();
    const conflicts: Array<{ branch: string; files: string[] }> = [];
    const results = idRecord<unknown>();

    for (const [id, f] of g.failed) failed[toOf(id)] = f;

    // Mescla na ordem das arestas do fork, para o resultado ser previsível.
    for (const b of g.branches) {
      const arrival = g.arrived.get(b.id);
      if (!arrival) continue;
      if (g.isolated && b.ws && isolation) {
        try {
          await isolation.commit(b.ws.cwd, `malha: ramo ${b.to}`);
          const m = await isolation.merge(parent.cwd, b.ws.ref);
          if (!m.ok) {
            conflicts.push({ branch: b.to, files: m.conflicts });
            failed[b.to] = {
              reason: "merge_conflict",
              message: m.conflicts.length ? `conflito em ${m.conflicts.join(", ")}` : (m.message ?? "o merge falhou"),
            };
            continue;
          }
        } catch (err) {
          failed[b.to] = { reason: "isolation_error", message: err instanceof Error ? err.message : String(err) };
          continue;
        }
      }
      if (arrival.from !== undefined) results[arrival.from] = outputs[arrival.from];
    }
    await removeWorktrees(g);

    const output = { ok: Object.keys(failed).length === 0, results, failed, conflicts };
    outputs[join.id] = output;
    await emit({ type: "node.finished", nodeId: join.id, visit, output, costUsd: 0, durationMs: Date.now() - startedAt }, parent);
    await advance(parent, join, output);
  };

  // ── Execução de um cursor ───────────────────────────────────────────

  /** Depois de um nó: fim, ou escolhe a aresta e segue com o cursor. */
  const advance = async (token: Token, node: GraphNode, output: unknown) => {
    if (node.type === "end") {
      if (node.outcome === "failure") await failToken(token, "end_failure", `fluxo terminou em "${node.id}" com falha`);
      else await endToken(token, output);
      return;
    }

    const edge = pickEdge(graph.edges, node.id, output);
    if (node.type === "agent" && node.review) {
      if (edge && isReviewEdgeId(edge.id) && (visits[node.id] ?? 0) > node.review.maxRounds) {
        const n = node.review.maxRounds;
        return failToken(token, "review_rejected", `a revisão "${node.label?.trim() || node.role}" ainda reprovou depois de ${n === 1 ? "1 volta" : `${n} voltas`} para correção`);
      }
      // Aprovou e nada vem depois: a execução termina com o relatório.
      if (!edge && !graph.edges.some((e) => e.from === node.id && !isReviewEdgeId(e.id))) return endToken(token, output);
    }
    if (!edge) {
      const rejected = node.type === "gate" && (output as { approved?: boolean }).approved === false;
      if (rejected) return failToken(token, "gate_rejected", `gate "${node.id}" reprovado`);
      // Todas as saídas eram condicionais e nenhuma valeu: erro de desenho do grafo, não fim normal.
      if (graph.edges.some((e) => e.from === node.id)) {
        return failToken(token, "no_edge", `nenhuma aresta de "${node.id}" casou com a saída`);
      }
      return endToken(token, output);
    }

    await emit({ type: "edge.taken", edgeId: edge.id, from: edge.from, to: edge.to }, token);
    token.prevId = node.id;
    token.prevOutput = output;
    token.current = edge.to;
    await runToken(token);
  };

  const doFork = async (token: Token, node: Extract<GraphNode, { type: "fork" }>, visit: number, startedAt: number) => {
    const outs = graph.edges.filter((e) => e.from === node.id);
    const gid = `${node.id}#${visit}`;
    const isolated = node.isolate && !!isolation;
    const branches: Group["branches"] = [];
    try {
      // Os ramos partem do que o cursor já fez: grava como commit antes de criar os worktrees.
      if (isolated) await isolation!.commit(token.cwd, `malha: antes do fork ${node.id}`);
      for (const [i, e] of outs.entries()) {
        const ws = isolated ? await isolation!.create(token.cwd, `${node.id}-${visit}-${e.to}`) : undefined;
        branches.push({ id: `${gid}:${i}`, to: e.to, ws });
      }
    } catch (err) {
      for (const b of branches) if (b.ws) await isolation!.remove(b.ws).catch(() => undefined);
      const message = err instanceof Error ? err.message : String(err);
      await emit({ type: "node.failed", nodeId: node.id, visit, error: message }, token);
      await failToken(token, "isolation_error", `fork "${node.id}": ${message}`);
      return;
    }

    const g: Group = {
      id: gid,
      forkNode: node.id,
      isolated: !!isolated,
      parent: { id: token.id, cwd: token.cwd, groups: token.groups },
      branches,
      settled: new Set(),
      arrived: new Map(),
      failed: new Map(),
    };
    groups.set(g.id, g);
    await emit(
      {
        type: "fork.started",
        nodeId: node.id,
        groupId: g.id,
        isolated: g.isolated,
        branches: branches.map((b) => ({ branchId: b.id, to: b.to, cwd: b.ws?.cwd, ref: b.ws?.ref })),
      },
      token,
    );
    const output = forkOutput(branches.map((b) => b.to));
    outputs[node.id] = output;
    await emit({ type: "node.finished", nodeId: node.id, visit, output, costUsd: 0, durationMs: Date.now() - startedAt }, token);

    for (const b of branches) {
      spawn(() =>
        runToken({
          id: b.id,
          current: b.to,
          prevId: node.id,
          prevOutput: output,
          cwd: b.ws?.cwd ?? token.cwd,
          groups: [...token.groups, g.id],
        }),
      );
    }
  };

  const runToken = async (token: Token): Promise<void> => {
    if (ctl.signal.aborted) return;

    const node = nodes.get(token.current)!;

    // Voltar ao chat encerra o pedido; numa chamada, voltar a quem está esperando devolve o resultado a ele.
    if (token.prevId !== undefined && (node.type === "chat" || token.call?.stack.includes(node.id))) {
      return endToken(token, token.prevOutput);
    }

    // Chegada a um join de um fork: o cursor espera ali; o último a chegar libera o join.
    if (node.type === "join") {
      const g = groupOf(token);
      if (g) return arrive(token, node, g);
    }

    const visit = (visits[node.id] = (visits[node.id] ?? 0) + 1);
    if (visit > graph.limits.maxVisitsPerNode) {
      return failToken(token, "visit_limit", `nó "${node.id}" excedeu maxVisitsPerNode (${graph.limits.maxVisitsPerNode})`);
    }
    const maxBudget = graph.limits.maxBudgetUsd;
    if (maxBudget !== undefined && costUsd >= maxBudget) {
      return failToken(token, "budget_exceeded", `orçamento de US$ ${maxBudget} esgotado (gasto US$ ${costUsd.toFixed(4)})`);
    }

    await emit({ type: "node.started", nodeId: node.id, visit }, token);
    const startedAt = Date.now();

    if (node.type === "fork") return doFork(token, node, visit, startedAt);

    // Só agentes e comandos mexem em arquivos; os demais nós não precisam de "foto".
    const tracker = node.type === "agent" || node.type === "command" ? trackerFor(token.cwd) : undefined;
    const slot = busy.get(token.cwd) ?? { active: 0, epoch: 0 };
    busy.set(token.cwd, slot);
    slot.active++;
    let myEpoch = ++slot.epoch;
    const alone = slot.active === 1;
    const before = tracker ? await safeSnapshot(tracker) : null;
    // Com chamadas, o que o chamado mexe fica com ele: o nó que chamou soma só os trechos em que trabalhou.
    const segments: Array<[string, string]> = [];
    let segStart = before;
    let hadCalls = false;

    // Os passos do agente chegam de forma síncrona; encadeamos para gravar em ordem antes do node.finished.
    let progressChain: Promise<void> = Promise.resolve();

    let output: unknown;
    let nodeCost = 0;
    let nodeUsage: TokenUsage | undefined;
    let agentText: string | undefined;
    try {
      switch (node.type) {
        case "trigger":
          output = undefined; // só um começo: a tarefa já traz o que aconteceu
          break;
        case "chat":
          if (callTargets(node.id, token).length === 0) {
            output = undefined; // direto: a mensagem segue pela ligação do chat
            break;
          }
        // falls through: com equipe, o chat é um coordenador (um agente cujas ferramentas são os blocos que ele chama)
        case "agent": {
          const targets = callTargets(node.id, token);
          const agent = node.type === "chat" ? coordinatorNode(node, targets, opts.graph) : node;
          const mem = opts.memoryFor?.(node.id);
          const tools: AgentTool[] = targets.map((target) => ({
            name: callToolName(target),
            description: describeCallee(target, opts.graph),
            run: async (request: string) => {
              const max = graph.limits.maxCalls;
              if (max !== undefined && calls >= max) {
                return `Limite de ${max} chamadas entre agentes nesta execução atingido: siga com o que já tem.`;
              }
              // Passagem: quem foi chamado passa para outro. Depois do teto, devolve para quem chamou.
              const maxHandoffs = graph.limits.maxHandoffs;
              if (token.call && maxHandoffs !== undefined && handoffs >= maxHandoffs) {
                return `Limite de ${maxHandoffs} passagens entre agentes atingido: não passe para mais ninguém; termine a sua parte e devolva o resultado para quem te chamou.`;
              }
              if (token.call) handoffs++;
              if (ctl.signal.aborted) throw new Error("execução cancelada");
              const callId = `call:${++calls}`;
              await progressChain.catch(() => undefined);
              await emit({ type: "call.started", callId, from: node.id, to: target.id, request }, token);
              // Quem chamou fica parado esperando: não conta como trabalho simultâneo na pasta.
              hadCalls = true;
              slot.active--;
              if (tracker && segStart) {
                const mid = await safeSnapshot(tracker);
                if (mid) segments.push([segStart, mid]);
              }
              let outcome = { ok: false, message: "a chamada não terminou" } as CallOutcome;
              try {
                await runToken({
                  id: callId,
                  current: target.id,
                  prevId: node.id,
                  prevOutput: { pedido: request, de: node.label?.trim() || node.id },
                  cwd: token.cwd,
                  groups: [],
                  call: { stack: [...(token.call?.stack ?? []), node.id], done: (r) => (outcome = r) },
                });
              } finally {
                slot.active++;
                segStart = tracker ? await safeSnapshot(tracker) : null;
                myEpoch = slot.epoch;
              }
              const text = outcome.ok ? callResultText(target, outcome.output) : `A chamada falhou: ${outcome.message}`;
              await emit({ type: "call.finished", callId, from: node.id, to: target.id, ok: outcome.ok, result: text.slice(0, 2000) }, token);
              return text;
            },
          }));
          // SonarQube no agente: analisa antes (se pedido) e põe no pedido o que o servidor aponta.
          const extra: string[] = [];
          if (agent.type === "agent" && agent.sonar) {
            const server = resolveSonarServer(opts.sonar);
            let told = "";
            if (agent.sonar === "analyze") {
              const print = await folderPrint(token.cwd);
              if (print && sonarAnalyzed.get(token.cwd) === print) {
                await emit({ type: "node.progress", nodeId: node.id, visit, kind: "text", text: "SonarQube: nada mudou desde a análise anterior" }, token);
              } else {
                await emit({ type: "node.progress", nodeId: node.id, visit, kind: "tool", text: "SonarQube: analisando o projeto antes de começar…" }, token);
                const r = await runCheck({ kind: "sonar" }, token.cwd, { signal: ctl.signal, sonar: opts.sonar, sonarBranch, timeoutMs: 15 * 60_000 });
                const why = r.skipped ?? (!r.ok && r.problems.length && !r.sonar ? r.problems[0] : undefined);
                if (why) {
                  told = why;
                  await emit({ type: "node.progress", nodeId: node.id, visit, kind: "text", text: `SonarQube: a análise não rodou (${why})` }, token);
                } else if (print) sonarAnalyzed.set(token.cwd, print);
              }
            }
            // Quem só lê (o Revisor) confere uma mudança: só os problemas dos arquivos que mudaram.
            const files = readsOnly(agent) ? await changedFiles(token.cwd, opts.workspaceInfo?.baseCommit) : null;
            const brief = await sonarBriefing(server, token.cwd, { branch: sonarBranch, signal: ctl.signal, ...(files?.length ? { files } : {}) });
            // Sem repetir o mesmo motivo duas vezes no andamento.
            if (!told || !brief.line.includes(told)) await emit({ type: "node.progress", nodeId: node.id, visit, kind: "text", text: brief.line }, token);
            extra.push(brief.text);
          }
          // Recados da pessoa para este agente: vão no fim do pedido, e o recebimento fica no histórico.
          if (node.type === "agent") {
            const notes = opts.inbox?.take(node.id) ?? [];
            if (notes.length) {
              extra.push(`# Recado da pessoa para você\n${notes.map((n) => `- ${n}`).join("\n")}\nLeve isso em conta a partir de agora.`);
              for (const text of notes) await emit({ type: "note.delivered", nodeId: node.id, visit, text }, token);
            }
          }
          const loopKey = !mem && revisitable.has(node.id) ? `${token.cwd}|${node.id}` : undefined;
          const loopResume = loopKey ? loopSessions.get(loopKey) : undefined;
          // Chamado por outro agente: o pedido de quem chamou é o que importa; a mensagem original da pessoa vai inteira
          // só quando é curta (um log colado de 20 mil caracteres não precisa ir a cada chamada).
          const taskText = token.call && task.length > CALLED_TASK_MAX ? `${task.slice(0, CALLED_TASK_MAX)}… (a mensagem continua; o que importa para você veio no pedido abaixo)` : task;
          const fullPrompt = buildAgentPrompt(taskText, token.prevId, token.prevOutput, attachments, extra);
          const memAgain = !!mem?.resume && workedWithMemory.has(node.id);
          let prompt = loopResume || memAgain ? buildContinuationPrompt(token.prevId, token.prevOutput, extra) : fullPrompt;
          await emit(
            { type: "node.input", nodeId: node.id, visit, prompt: prompt.slice(0, MAX_INPUT_CHARS), ...(attachments.length ? { attachments } : {}) },
            token,
          );
          const session = mem ? (mem.resume ? { resume: mem.resume } : {}) : loopKey ? (loopResume ? { resume: loopResume } : {}) : undefined;
          // O agente principal da conversa recebe as mensagens novas no meio do trabalho (se o runner souber).
          const inbox = opts.inbox;
          const followUps: FollowUps | undefined =
            node.type === "agent" && !token.call && inbox?.subscribe
              ? {
                  take: () => {
                    const notes = inbox.take(node.id);
                    for (const text of notes) {
                      progressChain = progressChain.then(() => emit({ type: "note.delivered", nodeId: node.id, visit, text }, token));
                    }
                    return notes;
                  },
                  onArrive: (listener) => inbox.subscribe!(node.id, listener),
                }
              : undefined;
          const request = (p: string, s: typeof session): AgentRunRequest => ({
            node: agent,
            ...(attachments.length ? { attachments } : {}),
            ...(tools.length ? { tools } : {}),
            ...(followUps ? { followUps } : {}),
            ...(s ? { session: s } : {}),
            prompt: p,
            cwd: token.cwd,
            signal: ctl.signal,
            budgetRemainingUsd: maxBudget === undefined ? undefined : maxBudget - costUsd,
            ...(opts.onDraft ? { onDraft: (d: AgentDraft) => opts.onDraft?.({ runId, nodeId: node.id, visit, ...d }) } : {}),
            onProgress: (p) => {
              progressChain = progressChain.then(() =>
                emit({ type: "node.progress", nodeId: node.id, visit, kind: p.kind, text: p.text }, token),
              );
            },
            askPermission: async (ask) => {
              if (!opts.permission) return false;
              await progressChain.catch(() => undefined); // o pedido aparece depois dos passos que o antecederam
              await emit({ type: "permission.requested", nodeId: node.id, visit, ...ask }, token);
              const branch = token.id === "main" ? undefined : token.id;
              const { allow } = await opts.permission({ runId, nodeId: node.id, visit, ...ask, ...(branch ? { branch } : {}) }, ctl.signal);
              await emit({ type: "permission.resolved", nodeId: node.id, visit, ...ask, allowed: allow }, token);
              return allow;
            },
            ...(opts.question
              ? {
                  askQuestions: async (questions: AgentQuestion[]) => {
                    await progressChain.catch(() => undefined);
                    await emit({ type: "question.requested", nodeId: node.id, visit, questions }, token);
                    const branch = token.id === "main" ? undefined : token.id;
                    const answers = await opts.question!({ runId, nodeId: node.id, visit, questions, ...(branch ? { branch } : {}) }, ctl.signal);
                    await emit(
                      {
                        type: "question.resolved",
                        nodeId: node.id,
                        visit,
                        answers: answers ? questions.map((q) => ({ question: q.question, answer: answers[q.question] ?? "" })).filter((a) => a.answer) : [],
                        skipped: answers === null,
                      },
                      token,
                    );
                    return answers;
                  },
                }
              : {}),
          });
          let res: AgentRunResult;
          try {
            res = await runner.run(request(prompt, session));
          } catch (err) {
            // A sessão da visita anterior sumiu ou não abriu: a etapa roda do zero, como antes
            if ((!loopResume && !memAgain) || ctl.signal.aborted) throw err;
            if (loopKey) loopSessions.delete(loopKey);
            prompt = fullPrompt;
            await emit({ type: "node.progress", nodeId: node.id, visit, kind: "text", text: "Não deu para continuar a sessão anterior: começando a etapa do zero." }, token);
            res = await runner.run(request(prompt, {}));
          }
          if (mem && res.sessionId) {
            mem.save(res.sessionId);
            workedWithMemory.add(node.id);
          }
          if (loopKey && res.sessionId) loopSessions.set(loopKey, res.sessionId);
          agentText = res.text;
          output = res.output;
          nodeCost = res.costUsd;
          nodeUsage = res.usage;
          break;
        }
        case "command":
          output = await runCommand(node.command, { cwd: token.cwd, timeoutMs: node.timeoutMs, signal: ctl.signal });
          break;
        case "check": {
          const results: CheckResult[] = [];
          for (const item of node.checks) {
            const r = await runCheck(item, token.cwd, { timeoutMs: node.timeoutMs, signal: ctl.signal, sonar: opts.sonar, sonarBranch });
            results.push(r);
            const before = node.compare ? baseline.get(r.key) : undefined;
            await emit({ type: "node.progress", nodeId: node.id, visit, kind: "text", text: checkLine(r, before) }, token);
          }
          output = summarizeChecks(node, results, (key) => baseline.get(key));
          break;
        }
        case "router":
        case "end":
        case "join":
          // Não executam nada: repassam a saída anterior (o router para as arestas decidirem).
          output = token.prevOutput ?? {};
          break;
        case "gate": {
          if (!opts.gate) throw new NodeError(`nó gate "${node.id}" sem GateHandler configurado`);
          const prompt = node.prompt ?? "Aprovar para continuar?";
          await emit({ type: "gate.requested", nodeId: node.id, prompt }, token);
          const d = (await opts.gate({ runId, nodeId: node.id, prompt, context: token.prevOutput }, ctl.signal)) as GateDecision;
          const note = d.comment?.trim();
          await emit({ type: "gate.decided", nodeId: node.id, ...(node.label?.trim() ? { label: node.label.trim() } : {}), approved: d.approved === true, ...(note ? { comment: note } : {}) }, token);
          // Aprovado, quem vem depois recebe também o que foi aprovado (senão só veria "approved: true").
          output = d.approved === true && token.prevOutput !== undefined ? { ...d, aprovado: token.prevOutput } : d;
          break;
        }
      }
    } catch (err) {
      slot.active--;
      await progressChain.catch(() => undefined);
      if (ctl.signal.aborted) return;
      const message = err instanceof Error ? err.message : String(err);
      await emit({ type: "node.failed", nodeId: node.id, visit, error: message }, token);
      return failToken(token, "node_error", `nó "${node.id}": ${message}`);
    }
    slot.active--;

    await progressChain;
    let changes: NodeChanges | undefined;
    if (tracker && before) {
      const contended = !(alone && slot.epoch === myEpoch);
      const after = contended ? null : await safeSnapshot(tracker);
      if (after && !hadCalls) changes = (await tracker.diff(before, after).catch(() => null)) ?? undefined;
      else if (after && segStart) {
        segments.push([segStart, after]);
        changes = mergeChanges(await Promise.all(segments.map(([a, b]) => tracker.diff(a, b).catch(() => null))));
      }
    }
    // Com isolamento, cada nó que mexe em arquivos vira um commit na branch da run (ou do ramo).
    if (isolation && (node.type === "agent" || node.type === "command")) {
      // Assinado: a revisão mostra que o trecho é deste agente (e não seu), mesmo com a sua identidade no git.
      const who = node.type === "agent" ? node.label?.trim() || node.role : node.label?.trim() || node.id;
      await isolation.commit(token.cwd, `malha: ${node.id}\n\n${agentTrailers(who, node.id, runId)}`).catch(() => undefined);
    }

    // Etapa que precisa da sua aprovação: pergunta antes de dar a etapa por terminada (se o app fechar no meio, a etapa
    // roda de novo ao retomar, em vez de seguir sem a aprovação).
    let decision: GateDecision | undefined;
    if (node.type === "agent" && node.approval) {
      if (!opts.gate) return failToken(token, "node_error", `a etapa "${node.id}" pede aprovação, mas não há quem aprove nesta execução`);
      const who = node.label?.trim() || node.role;
      const prompt = `Aprovar o que "${who}" fez?`;
      await emit({ type: "gate.requested", nodeId: node.id, prompt }, token);
      try {
        decision = await opts.gate({ runId, nodeId: node.id, prompt, context: output, agent: who }, ctl.signal);
      } catch (err) {
        if (ctl.signal.aborted) return;
        return failToken(token, "node_error", `aprovação de "${node.id}": ${err instanceof Error ? err.message : String(err)}`);
      }
      const note = decision.comment?.trim();
      await emit({ type: "gate.decided", nodeId: node.id, approved: decision.approved, ...(decision.rework ? { rework: true } : {}), ...(note ? { comment: note } : {}), agent: who }, token);
      await emit(
        {
          type: "node.progress",
          nodeId: node.id,
          visit,
          kind: "text",
          text: decision.approved ? (note ? `Aprovado por você: ${note}` : "Aprovado por você") : decision.rework && note ? `Devolvido por você: ${note}` : note ? `Reprovado por você: ${note}` : "Reprovado por você",
        },
        token,
      );
    }

    costUsd += nodeCost;
    outputs[node.id] = output;
    const files = agentText !== undefined ? await outputFiles(agentText, token.cwd, changes).catch(() => []) : [];
    await emit(
      {
        type: "node.finished",
        nodeId: node.id,
        visit,
        output,
        costUsd: nodeCost,
        ...(nodeUsage ? { usage: nodeUsage } : {}),
        durationMs: Date.now() - startedAt,
        changes,
        ...(files.length ? { files } : {}),
      },
      token,
    );

    if (decision && !decision.approved) {
      const ask = decision.comment?.trim();
      if (decision.rework && ask) {
        // De volta ao mesmo agente, com o seu pedido e o que ele tinha entregado (é mais uma visita da etapa)
        token.prevId = node.id;
        token.prevOutput = { pedido_de_ajuste: ask, sua_entrega_anterior: output };
        return runToken(token);
      }
      return failToken(token, "gate_rejected", `"${node.label?.trim() || node.id}" reprovado por você${ask ? `: ${ask}` : ""}`);
    }

    // Chegou recado enquanto ele trabalhava: ele volta e continua de onde parou, com o recado (mais uma visita).
    if (node.type === "agent" && !token.call && opts.inbox?.has(node.id) && !ctl.signal.aborted) {
      token.prevId = node.id;
      token.prevOutput = { sua_entrega_anterior: output };
      return runToken(token);
    }

    await advance(token, node, output);
  };

  // ── Partida ─────────────────────────────────────────────────────────

  const startTokens: Token[] = resume
    ? resume.tokens.map((t) => ({ ...t }))
    : [{ id: "main", current: graph.entry, cwd, groups: [] }];

  if (resume) {
    await emit({ type: "run.resumed", fromNode: startTokens[0]?.current ?? resume.groups[0]?.forkNode ?? graph.entry });
    for (const g of resume.groups) {
      groups.set(g.id, {
        id: g.id,
        forkNode: g.forkNode,
        isolated: g.isolated,
        parent: { id: g.parent.id, cwd: g.parent.cwd, groups: g.parent.groups },
        branches: g.branches,
        settled: new Set(g.settled),
        arrived: new Map(Object.entries(g.arrived)),
        failed: new Map(Object.entries(g.failed)),
        joinNode: g.joinNode,
      });
    }
  } else {
    await emit({ type: "run.started", graphId: graph.id, graphName: graph.name, task, cwd, workspace: opts.workspaceInfo, ...(attachments.length ? { attachments } : {}) });
    // Etapas de verificação comparam com o projeto como estava antes de qualquer agente mexer nele.
    const items = baselineItems(graph.nodes);
    if (items.length > 0) {
      await emit({ type: "baseline.started", checks: items.map(checkLabel) });
      const results: CheckResult[] = [];
      for (const item of items) {
        if (ctl.signal.aborted) break;
        try {
          results.push(await runCheck(item, cwd, { signal: ctl.signal, sonar: opts.sonar }));
        } catch {
          // Cancelada no meio, ou o comando nem abriu: sem medição de antes para esta verificação.
        }
      }
      for (const r of results) baseline.set(r.key, r);
      if (!ctl.signal.aborted) await emit({ type: "baseline.measured", results });
    }
  }

  if (!ctl.signal.aborted) for (const t of startTokens) spawn(() => runToken(t));
  // Forks que já tinham todos os ramos resolvidos quando a run parou: só falta o join.
  for (const g of groups.values()) if (g.settled.size === g.branches.length) spawn(() => releaseGroup(g));

  while (live.size > 0) await Promise.race(live);
  opts.signal?.removeEventListener("abort", onAbort);

  if (fatal !== undefined) throw fatal;

  const finish = async (status: RunStatus, reason?: FailureReason, message?: string): Promise<RunResult> => {
    await emit({ type: "run.finished", status, reason, message, costUsd });
    return { runId, status, reason, message, costUsd, outputs, visits };
  };
  if (opts.signal?.aborted) return finish("cancelled");
  if (runFailure) return finish("failed", runFailure.reason, runFailure.message);
  return finish("completed");
}

// ── SonarQube: o que mudou e se mudou ──

/** O agente só lê (não edita nem roda comandos livres): quem confere uma mudança. */
function readsOnly(agent: { permissionMode?: string; allowedTools?: string[] }): boolean {
  if (agent.permissionMode === "auto" || agent.permissionMode === "acceptEdits") return false;
  return !(agent.allowedTools ?? []).some((t) => /^(Write|Edit|MultiEdit|NotebookEdit)\b/.test(t) || t === "Bash");
}

/** Os arquivos que mudaram na pasta desde `base` (ou desde o último commit), mais os novos ainda fora do git. */
async function changedFiles(cwd: string, base?: string): Promise<string[] | null> {
  const diff = await git(cwd, ["diff", "--name-only", "--no-renames", base ?? "HEAD"]).catch(() => null);
  if (!diff || diff.code !== 0) return null;
  const fresh = await git(cwd, ["ls-files", "--others", "--exclude-standard"]).catch(() => null);
  const all = [...diff.stdout.split("\n"), ...(fresh?.code === 0 ? fresh.stdout.split("\n") : [])].map((l) => l.trim()).filter(Boolean);
  return [...new Set(all)];
}

/** Uma impressão do estado da pasta (commit atual + o que mudou fora dele). Sem git, `null`: analisa sempre. */
async function folderPrint(cwd: string): Promise<string | null> {
  const head = await git(cwd, ["rev-parse", "HEAD"]).catch(() => null);
  if (!head || head.code !== 0) return null;
  const status = await git(cwd, ["status", "--porcelain", "-uall"]).catch(() => null);
  const diff = await git(cwd, ["diff", "HEAD", "--no-color", "--no-ext-diff"]).catch(() => null);
  return createHash("sha1").update(head.stdout).update(status?.stdout ?? "").update(diff?.stdout ?? "").digest("hex");
}
