import { REVIEW_DEFAULT_ROUNDS, REVIEW_MAX_ROUNDS, type Graph, type GraphEdge, type GraphNode } from "@malha/graph-schema";

// Antes da revisão com volta, o laço dev ⇄ revisor era desenhado à mão: o revisor respondia perguntas (um campo
// sim/não) e um bloco de Decisão mandava de volta ao dev quando a resposta era "não". Ao abrir um pipeline assim, ele
// passa para o jeito novo: o revisor ganha `review`, perde as perguntas, e a Decisão e o Fim que sobram saem.

type Agent = Extract<GraphNode, { type: "agent" }>;

const isFlow = (e: GraphEdge) => e.kind !== "call";

/** Campos sim/não das perguntas do agente. */
function booleanFields(n: Agent): Set<string> {
  const props = (n.outputSchema as { properties?: Record<string, { type?: unknown }> } | undefined)?.properties ?? {};
  return new Set(Object.entries(props).filter(([, p]) => p?.type === "boolean").map(([k]) => k));
}

/** `from` chega em `to` seguindo as ligações do fluxo? */
function reaches(edges: GraphEdge[], from: string, to: string): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === to) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const e of edges) if (e.from === id && isFlow(e)) stack.push(e.to);
  }
  return false;
}

export interface LegacyUpgrade {
  graph: Graph;
  /** Nomes dos revisores convertidos (vazio se nada mudou). */
  converted: string[];
  /** Revisores que tinham, além da volta, uma ligação comum para quem corrige (que fazia voltar mesmo aprovando). */
  duplicates: string[];
}

/** Tira as ligações comuns do revisor para quem corrige: a volta é da revisão, só quando reprova. */
export function dropDuplicateReturns(graph: Graph): { graph: Graph; duplicates: string[] } {
  const duplicates: string[] = [];
  const drop = new Set<string>();
  for (const n of graph.nodes) {
    if (n.type !== "agent" || !n.review) continue;
    const dup = graph.edges.filter((e) => e.from === n.id && e.to === n.review!.returnTo && isFlow(e));
    if (dup.length) {
      dup.forEach((e) => drop.add(e.id));
      duplicates.push(n.label?.trim() || n.id);
    }
  }
  return drop.size ? { graph: { ...graph, edges: graph.edges.filter((e) => !drop.has(e.id)) }, duplicates } : { graph, duplicates };
}

/** Converte os laços de revisão desenhados à mão para a revisão com volta. Não mexe no que não reconhece. */
export function upgradeLegacyReviews(input: Graph): LegacyUpgrade {
  let graph = input;
  const converted: string[] = [];
  for (const node of input.nodes) {
    if (node.type !== "agent" || node.review) continue;
    const fields = booleanFields(node);
    if (fields.size === 0) continue;
    const next = convertOne(graph, node.id, fields);
    if (next) {
      graph = next;
      converted.push(node.label?.trim() || node.id);
    }
  }
  const clean = dropDuplicateReturns(graph);
  return { graph: clean.graph, converted, duplicates: clean.duplicates };
}

function convertOne(graph: Graph, reviewerId: string, fields: Set<string>): Graph | null {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const outs = graph.edges.filter((e) => e.from === reviewerId && isFlow(e));
  // As decisões saem do próprio revisor ou de uma Decisão logo depois dele (que só ele alimenta).
  let deciderId = reviewerId;
  if (outs.length === 1 && !outs[0]!.condition && byId.get(outs[0]!.to)?.type === "router") {
    const router = outs[0]!.to;
    if (graph.edges.some((e) => e.to === router && e.from !== reviewerId)) return null;
    deciderId = router;
  }
  const decisions = graph.edges.filter((e) => e.from === deciderId && isFlow(e));
  // Todas as condições falam de um mesmo campo sim/não; uma delas, "não", volta para um agente que leva ao revisor.
  const field = decisions.find((e) => e.condition)?.condition?.path;
  if (!field || !fields.has(field)) return null;
  if (decisions.some((e) => e.condition && (e.condition.path !== field || typeof e.condition.equals !== "boolean"))) return null;
  const back = decisions.filter((e) => e.condition?.equals === false);
  const ahead = decisions.filter((e) => e.condition?.equals !== false);
  if (back.length !== 1 || ahead.length > 1) return null;
  const fixer = byId.get(back[0]!.to);
  if (!fixer || fixer.type !== "agent" || fixer.id === reviewerId || !reaches(graph.edges, fixer.id, reviewerId)) return null;

  const drop = new Set<string>(decisions.map((e) => e.id));
  if (deciderId !== reviewerId) drop.add(outs[0]!.id);
  const removeNodes = new Set<string>();
  if (deciderId !== reviewerId) removeNodes.add(deciderId);
  // Para onde ia quando aprovava: um Fim de sucesso que só servia a isto sai; qualquer outra coisa vira ligação comum.
  const target = ahead[0] ? byId.get(ahead[0].to) : undefined;
  const newEdges: GraphEdge[] = [];
  if (target) {
    const onlyUse = graph.edges.filter((e) => e.to === target.id && !drop.has(e.id)).length === 0;
    if (target.type === "end" && target.outcome !== "failure" && onlyUse && graph.entry !== target.id) removeNodes.add(target.id);
    else newEdges.push({ id: `${reviewerId}-${target.id}`.replace(/[^\w-]/g, "-"), from: reviewerId, to: target.id });
  }

  const maxRounds = Math.min(REVIEW_MAX_ROUNDS, Math.max(1, Math.min(REVIEW_DEFAULT_ROUNDS, graph.limits.maxVisitsPerNode - 1)));
  const taken = new Set(graph.edges.map((e) => e.id));
  return {
    ...graph,
    nodes: graph.nodes
      .filter((n) => !removeNodes.has(n.id))
      .map((n) => {
        if (n.id !== reviewerId || n.type !== "agent") return n;
        const { outputSchema: _old, ...rest } = n;
        return { ...rest, review: { returnTo: fixer.id, maxRounds } };
      }),
    edges: [
      ...graph.edges.filter((e) => !drop.has(e.id) && !removeNodes.has(e.from) && !removeNodes.has(e.to)),
      ...newEdges.map((e) => (taken.has(e.id) ? { ...e, id: `${e.id}-2` } : e)),
    ],
  };
}
