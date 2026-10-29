import { randomUUID } from "node:crypto";
import type { Graph, GraphNode } from "@malha/graph-schema";
import { runCommand } from "./command.js";
import { pickEdge } from "./conditions.js";
import type {
  AgentRunner,
  EventSink,
  FailureReason,
  GateHandler,
  RunEvent,
  RunEventBody,
  RunResult,
  RunStatus,
} from "./types.js";

export interface RunOptions {
  graph: Graph;
  task: string;
  /** Diretório onde os agentes e comandos trabalham (na fase 4 vira um worktree por run). */
  cwd: string;
  runner: AgentRunner;
  sink?: EventSink;
  gate?: GateHandler;
  signal?: AbortSignal;
  runId?: string;
}

class NodeError extends Error {}

/** Monta o prompt de um nó agente: a tarefa + a saída do nó que o alimentou. */
export function buildAgentPrompt(task: string, prevId: string | undefined, prevOutput: unknown): string {
  const parts = [`# Tarefa\n${task}`];
  if (prevId !== undefined && prevOutput !== undefined) {
    parts.push(`# Saída do nó anterior (${prevId})\n\`\`\`json\n${JSON.stringify(prevOutput, null, 2)}\n\`\`\``);
  }
  return parts.join("\n\n");
}

/**
 * Executa o grafo de forma sequencial: um nó por vez, seguindo a primeira aresta
 * cuja condição vale. Paralelismo (fan-out/join) entra na fase 4.
 */
export async function runGraph(opts: RunOptions): Promise<RunResult> {
  const { graph, task, cwd, runner, signal } = opts;
  const runId = opts.runId ?? randomUUID();
  const nodes = new Map<string, GraphNode>(graph.nodes.map((n) => [n.id, n]));

  let seq = 0;
  let costUsd = 0;
  const outputs: Record<string, unknown> = {};
  const visits: Record<string, number> = {};

  const emit = async (body: RunEventBody) => {
    const event = { ...body, runId, seq: ++seq, ts: new Date().toISOString() } as RunEvent;
    await opts.sink?.emit(event);
  };

  const finish = async (status: RunStatus, reason?: FailureReason, message?: string): Promise<RunResult> => {
    await emit({ type: "run.finished", status, reason, message, costUsd });
    return { runId, status, reason, message, costUsd, outputs, visits };
  };

  await emit({ type: "run.started", graphId: graph.id, task, cwd });

  let currentId = graph.entry;
  let prevId: string | undefined;
  let prevOutput: unknown;

  for (;;) {
    if (signal?.aborted) return finish("cancelled");

    const node = nodes.get(currentId)!;
    const visit = (visits[node.id] = (visits[node.id] ?? 0) + 1);

    if (visit > graph.limits.maxVisitsPerNode) {
      return finish("failed", "visit_limit", `nó "${node.id}" excedeu maxVisitsPerNode (${graph.limits.maxVisitsPerNode})`);
    }
    const maxBudget = graph.limits.maxBudgetUsd;
    if (maxBudget !== undefined && costUsd >= maxBudget) {
      return finish("failed", "budget_exceeded", `orçamento de US$ ${maxBudget} esgotado (gasto US$ ${costUsd.toFixed(4)})`);
    }

    await emit({ type: "node.started", nodeId: node.id, visit });
    const startedAt = Date.now();

    let output: unknown;
    let nodeCost = 0;
    try {
      switch (node.type) {
        case "agent": {
          const res = await runner.run({
            node,
            prompt: buildAgentPrompt(task, prevId, prevOutput),
            cwd,
            signal,
            budgetRemainingUsd: maxBudget === undefined ? undefined : maxBudget - costUsd,
          });
          output = res.output;
          nodeCost = res.costUsd;
          break;
        }
        case "command":
          output = await runCommand(node.command, { cwd, timeoutMs: node.timeoutMs, signal });
          break;
        case "router":
        case "end":
          // Não executam nada: repassam a saída anterior (o router para as arestas decidirem).
          output = prevOutput ?? {};
          break;
        case "gate": {
          if (!opts.gate) throw new NodeError(`nó gate "${node.id}" sem GateHandler configurado`);
          const prompt = node.prompt ?? "Aprovar para continuar?";
          await emit({ type: "gate.requested", nodeId: node.id, prompt });
          output = await opts.gate({ runId, nodeId: node.id, prompt, context: prevOutput }, signal);
          break;
        }
      }
    } catch (err) {
      if (signal?.aborted) return finish("cancelled");
      const message = err instanceof Error ? err.message : String(err);
      await emit({ type: "node.failed", nodeId: node.id, visit, error: message });
      return finish("failed", "node_error", `nó "${node.id}": ${message}`);
    }

    costUsd += nodeCost;
    outputs[node.id] = output;
    await emit({
      type: "node.finished",
      nodeId: node.id,
      visit,
      output,
      costUsd: nodeCost,
      durationMs: Date.now() - startedAt,
    });

    if (node.type === "end") {
      return node.outcome === "failure"
        ? finish("failed", "end_failure", `fluxo terminou em "${node.id}" com falha`)
        : finish("completed");
    }

    const edge = pickEdge(graph.edges, node.id, output);
    if (!edge) {
      const rejected = node.type === "gate" && (output as { approved?: boolean }).approved === false;
      if (rejected) return finish("failed", "gate_rejected", `gate "${node.id}" reprovado`);
      const hasOutgoing = graph.edges.some((e) => e.from === node.id);
      // Todas as saídas eram condicionais e nenhuma valeu: erro de desenho do grafo, não fim normal.
      if (hasOutgoing) return finish("failed", "no_edge", `nenhuma aresta de "${node.id}" casou com a saída`);
      return finish("completed");
    }

    await emit({ type: "edge.taken", edgeId: edge.id, from: edge.from, to: edge.to });
    prevId = node.id;
    prevOutput = output;
    currentId = edge.to;
  }
}
