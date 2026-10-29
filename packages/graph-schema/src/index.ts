import { z } from "zod";

export const GRAPH_SCHEMA_VERSION = 1;

const Position = z.object({ x: z.number(), y: z.number() });

const NodeBase = {
  id: z.string().min(1),
  label: z.string().optional(),
  // Só o editor visual usa; o engine ignora.
  position: Position.optional(),
};

export const AgentNode = z.object({
  ...NodeBase,
  type: z.literal("agent"),
  role: z.string().min(1),
  systemPrompt: z.string(),
  model: z.string().optional(),
  allowedTools: z.array(z.string()).default([]),
  permissionMode: z
    .enum(["plan", "acceptEdits", "dontAsk", "manual"])
    .default("acceptEdits"),
  maxTurns: z.number().int().positive().optional(),
  // JSON Schema da saída estruturada; é o contrato que os roteadores leem.
  outputSchema: z.record(z.string(), z.unknown()).optional(),
});

export const CommandNode = z.object({
  ...NodeBase,
  type: z.literal("command"),
  command: z.string().min(1),
  timeoutMs: z.number().int().positive().optional(),
});

export const RouterNode = z.object({
  ...NodeBase,
  type: z.literal("router"),
});

export const GateNode = z.object({
  ...NodeBase,
  type: z.literal("gate"),
  prompt: z.string().optional(),
});

// Ponto final explícito do fluxo. Sem ele, uma aresta condicional que não casa
// é erro (`no_edge`), então o "fim feliz" de um loop precisa apontar para um `end`.
export const EndNode = z.object({
  ...NodeBase,
  type: z.literal("end"),
  outcome: z.enum(["success", "failure"]).default("success"),
});

export const GraphNode = z.discriminatedUnion("type", [
  AgentNode,
  CommandNode,
  RouterNode,
  GateNode,
  EndNode,
]);

// Condição sobre a saída do nó de origem: `path` aponta para um campo
// (ex.: "approved") e `equals` é o valor esperado. Sem condição = sempre segue.
export const EdgeCondition = z.object({
  path: z.string().min(1),
  equals: z.union([z.string(), z.number(), z.boolean(), z.null()]),
});

export const GraphEdge = z.object({
  id: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
  label: z.string().optional(),
  condition: EdgeCondition.optional(),
});

export const GraphLimits = z.object({
  // Teto de execuções por nó: protege loops dev ⇄ revisor.
  maxVisitsPerNode: z.number().int().positive().default(5),
  maxBudgetUsd: z.number().positive().optional(),
});

export const Graph = z
  .object({
    version: z.literal(GRAPH_SCHEMA_VERSION),
    id: z.string().min(1),
    name: z.string().min(1),
    entry: z.string().min(1),
    nodes: z.array(GraphNode).min(1),
    edges: z.array(GraphEdge).default([]),
    limits: GraphLimits.default({ maxVisitsPerNode: 5 }),
  })
  .superRefine((g, ctx) => {
    const ids = new Set<string>();
    for (const [i, n] of g.nodes.entries()) {
      if (ids.has(n.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["nodes", i, "id"],
          message: `id de nó duplicado: ${n.id}`,
        });
      }
      ids.add(n.id);
    }
    if (!ids.has(g.entry)) {
      ctx.addIssue({
        code: "custom",
        path: ["entry"],
        message: `nó de entrada inexistente: ${g.entry}`,
      });
    }
    const edgeIds = new Set<string>();
    for (const [i, e] of g.edges.entries()) {
      if (edgeIds.has(e.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["edges", i, "id"],
          message: `id de aresta duplicado: ${e.id}`,
        });
      }
      edgeIds.add(e.id);
      for (const end of ["from", "to"] as const) {
        if (!ids.has(e[end])) {
          ctx.addIssue({
            code: "custom",
            path: ["edges", i, end],
            message: `aresta aponta para nó inexistente: ${e[end]}`,
          });
        }
      }
    }
  });

export type Graph = z.infer<typeof Graph>;
export type GraphNode = z.infer<typeof GraphNode>;
export type GraphEdge = z.infer<typeof GraphEdge>;
export type AgentNode = z.infer<typeof AgentNode>;

export function parseGraph(input: unknown): Graph {
  return Graph.parse(input);
}
