import type { GraphEdge } from "@malha/graph-schema";

/** Lê `a.b.c` de um valor; devolve undefined se algum passo não existir. */
export function getPath(value: unknown, path: string): unknown {
  let cur: unknown = value;
  for (const key of path.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

/** Aresta sem condição sempre vale; com condição, compara o campo da saída (igualdade estrita). */
export function edgeMatches(edge: GraphEdge, output: unknown): boolean {
  if (!edge.condition) return true;
  return getPath(output, edge.condition.path) === edge.condition.equals;
}

/**
 * Escolhe a aresta de saída: a primeira, na ordem declarada, cuja condição vale.
 * Por isso a aresta de fallback (sem condição) deve vir depois das condicionais.
 */
export function pickEdge(edges: GraphEdge[], from: string, output: unknown): GraphEdge | undefined {
  return edges.find((e) => e.from === from && edgeMatches(e, output));
}
