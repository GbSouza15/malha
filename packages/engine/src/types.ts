import type { AgentNode } from "@malha/graph-schema";

// ── Runner ──────────────────────────────────────────────────────────────
// O engine não sabe falar com o Claude: ele pede a um AgentRunner.
// Implementações: claude-cli (dev pessoal), agent-sdk/API key (produto), fake (testes).

export interface AgentRunRequest {
  node: AgentNode;
  prompt: string;
  cwd: string;
  signal?: AbortSignal;
  /** Orçamento restante da run; o runner deve respeitá-lo quando suportar. */
  budgetRemainingUsd?: number;
}

export interface AgentRunResult {
  /** Saída estruturada (se o nó tem outputSchema) ou `{ text }`. É o que as arestas avaliam. */
  output: unknown;
  text: string;
  costUsd: number;
  turns?: number;
}

export interface AgentRunner {
  run(req: AgentRunRequest): Promise<AgentRunResult>;
}

// ── Gate (aprovação humana) ─────────────────────────────────────────────

export interface GateRequest {
  runId: string;
  nodeId: string;
  prompt: string;
  /** Saída do nó anterior, para o humano decidir com contexto. */
  context: unknown;
}

export interface GateDecision {
  approved: boolean;
  comment?: string;
}

export type GateHandler = (req: GateRequest, signal?: AbortSignal) => Promise<GateDecision>;

// ── Eventos ─────────────────────────────────────────────────────────────
// A run inteira é descrita por uma sequência de eventos (event sourcing leve):
// a UI e o store de histórico consomem o mesmo fluxo.

export type RunStatus = "completed" | "failed" | "cancelled";

export type FailureReason =
  | "node_error"
  | "visit_limit"
  | "budget_exceeded"
  | "gate_rejected"
  | "no_edge"
  | "end_failure";

export type RunEventBody =
  | { type: "run.started"; graphId: string; task: string; cwd: string }
  | { type: "node.started"; nodeId: string; visit: number }
  | {
      type: "node.finished";
      nodeId: string;
      visit: number;
      output: unknown;
      costUsd: number;
      durationMs: number;
    }
  | { type: "node.failed"; nodeId: string; visit: number; error: string }
  | { type: "gate.requested"; nodeId: string; prompt: string }
  | { type: "edge.taken"; edgeId: string; from: string; to: string }
  | { type: "run.finished"; status: RunStatus; reason?: FailureReason; message?: string; costUsd: number };

export type RunEvent = RunEventBody & { runId: string; seq: number; ts: string };

export interface EventSink {
  emit(event: RunEvent): void | Promise<void>;
}

// ── Resultado ───────────────────────────────────────────────────────────

export interface RunResult {
  runId: string;
  status: RunStatus;
  reason?: FailureReason;
  message?: string;
  costUsd: number;
  /** Última saída de cada nó. */
  outputs: Record<string, unknown>;
  visits: Record<string, number>;
}
