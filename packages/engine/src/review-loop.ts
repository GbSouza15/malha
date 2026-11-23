import { reviewEdgeId, type Graph, type GraphEdge, type GraphNode } from "@malha/graph-schema";

// Revisão com volta (`AgentNode.review`): o revisor diz se aprova, escreve o relatório e, se reprovar, o que corrigir.
// Antes de rodar, o Malha monta o que antes era desenhado à mão: a saída estruturada do revisor e a ligação de volta
// para quem corrige (só quando reprovou). Aprovou, segue pelas ligações normais; sem nenhuma, a execução termina ali.

/** A saída do revisor: é o que a ligação de volta lê e o que o relatório final mostra. */
export const REVIEW_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    aprovado: { type: "boolean", description: "true só se o trabalho pode ser entregue como está" },
    relatorio: { type: "string", description: "Relatório da revisão em markdown: o que foi feito, o que foi conferido e o resultado" },
    correcoes: { type: "string", description: "Se reprovou: a lista do que corrigir, uma por item, com arquivo e motivo. Vazio se aprovou" },
  },
  required: ["aprovado", "relatorio", "correcoes"],
  additionalProperties: false,
} as const;

export interface ReviewOutput {
  aprovado: boolean;
  relatorio: string;
  correcoes: string;
}

/** É a saída de uma revisão com volta? */
export function isReviewOutput(v: unknown): v is ReviewOutput {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return typeof o["aprovado"] === "boolean" && typeof o["relatorio"] === "string" && typeof o["correcoes"] === "string";
}

/** Quantas vezes a revisão devolveu o trabalho nesta execução (pelas entregas dela que reprovaram). */
export function reviewRounds(events: ReadonlyArray<{ type: string; nodeId?: string; output?: unknown }>, nodeId: string): number {
  return events.filter((e) => e.type === "node.finished" && e.nodeId === nodeId && isReviewOutput(e.output) && !e.output.aprovado).length;
}

const labelOf = (n: GraphNode | undefined, id: string) => (n && "label" in n && n.label?.trim()) || (n?.type === "agent" ? n.role : id);

/** O que o revisor precisa saber sobre como responder (vai junto das instruções dele). */
export function reviewInstructions(fixer: string, maxRounds: number): string {
  return [
    "# Como entregar a revisão",
    `Você revisa o trabalho de "${fixer}". Responda na saída estruturada:`,
    "- aprovado: true só se o trabalho pode ser entregue como está (critérios atendidos e, se houver SonarQube, o Quality Gate passando); senão false.",
    "- relatorio: o relatório da revisão em markdown. Se aprovou, é o relatório final que a pessoa vai ler.",
    `- correcoes: se reprovou, o que "${fixer}" deve corrigir, item por item (arquivo, problema, o que fazer). Só isso volta para ele, então seja específico. Vazio se aprovou.`,
    `O trabalho pode voltar para correção até ${maxRounds === 1 ? "1 vez" : `${maxRounds} vezes`}. Não pergunte nada: quem decide é a sua resposta.`,
  ].join("\n");
}

/**
 * O grafo que roda: cada revisão ganha a saída estruturada, as instruções de resposta e a ligação de volta (antes das
 * outras, para valer primeiro). O teto de visitas sobe o bastante para as voltas pedidas caberem.
 */
export function expandReviews<G extends Pick<Graph, "nodes" | "edges" | "limits">>(graph: G): G {
  if (!graph.nodes.some((n) => n.type === "agent" && n.review)) return graph;
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const back: GraphEdge[] = [];
  let neededVisits = graph.limits.maxVisitsPerNode;
  const nodes = graph.nodes.map((n): GraphNode => {
    if (n.type !== "agent" || !n.review) return n;
    const { returnTo, maxRounds } = n.review;
    back.push({ id: reviewEdgeId(n.id), from: n.id, to: returnTo, label: "reprovado: corrigir", condition: { path: "aprovado", equals: false } });
    // Quem corrige roda uma vez mais do que as voltas (a primeira entrega); a revisão também.
    neededVisits = Math.max(neededVisits, maxRounds + 1);
    const how = reviewInstructions(labelOf(byId.get(returnTo), returnTo), maxRounds);
    return { ...n, outputSchema: { ...REVIEW_OUTPUT_SCHEMA }, systemPrompt: [n.systemPrompt.trim(), how].filter(Boolean).join("\n\n") };
  });
  // A volta vem antes das ligações normais da revisão: `pickEdge` escolhe a primeira que vale.
  return { ...graph, nodes, edges: [...back, ...graph.edges], limits: { ...graph.limits, maxVisitsPerNode: neededVisits } };
}
