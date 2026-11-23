import type { Edge, Node } from "@xyflow/react";
import { t } from "./i18n";
import { Graph as GraphSchema, GRAPH_SCHEMA_VERSION, REVIEW_DEFAULT_ROUNDS, reviewEdgeId, type Graph, type GraphEdge, type GraphNode } from "@malha/graph-schema";

// O editor guarda o grafo no formato do React Flow (nós com posição medida, arestas),
// e este módulo converte de/para o schema do pipeline, que é a fonte de verdade em disco.

export type NodeType = GraphNode["type"];
export type EdgeCondition = NonNullable<GraphEdge["condition"]>;

export type NodeData = { spec: GraphNode };
export type FlowNode = Node<NodeData, "malha">;
/** `back`/`lane` são derivados só para desenhar (aresta que volta e sua pista); nunca vão para o arquivo. */
export type EdgeData = { condition?: EdgeCondition; back?: boolean; lane?: number; kind?: "call"; review?: true };

/** Ligação "pode chamar": ferramenta de quem está na origem, não um caminho do fluxo. */
export const isCallEdge = (e: Pick<FlowEdge, "data">) => e.data?.kind === "call";
export type FlowEdge = Edge<EdgeData>;

export interface GraphMeta {
  id: string;
  name: string;
  description?: string;
  entry: string;
  limits: Graph["limits"];
  /** Notas, textos, formas e desenhos do canvas. */
  annotations?: NonNullable<Graph["annotations"]>;
}

export const NODE_TYPE_LABEL: Record<NodeType, string> = {
  agent: t("Agente"),
  command: t("Comando"),
  check: t("Verificação"),
  router: t("Decisão"),
  gate: t("Aprovação"),
  end: t("Fim"),
  fork: t("Paralelo"),
  join: t("Juntar"),
  chat: t("Chat"),
  trigger: t("Gatilho"),
};

/** Uma frase do que cada tipo de etapa faz, mostrada ao adicionar e no inspetor. */
export const NODE_TYPE_HINT: Record<NodeType, string> = {
  agent: t("Uma IA com um papel e instruções, como dev ou revisor."),
  command: t("Roda um comando no terminal, como testes ou build."),
  check: t("Roda testes, tipos, lint e segurança e compara com antes das mudanças."),
  router: t("Escolhe o próximo passo pelas condições das ligações."),
  gate: t("Pausa e pede a sua aprovação antes de seguir."),
  fork: t("Divide o trabalho em ramos que rodam ao mesmo tempo."),
  join: t("Espera os ramos paralelos terminarem e junta os resultados."),
  end: t("Onde o pipeline termina, com sucesso ou falha."),
  chat: t("Uma conversa: você pede pelo chat e quem estiver ligado a ele trabalha."),
  trigger: t("Roda o pipeline sozinho: num horário, quando um arquivo muda ou por webhook."),
};

export const DEFAULT_LIMITS: Graph["limits"] = { maxVisitsPerNode: 5 };

// ── Conversão ───────────────────────────────────────────────────────────

const COL_WIDTH = 400; // largura da janela do nó (280) + espaço para a legenda da aresta
const ROW_HEIGHT = 360; // o bloco de agente tem 192, e 340 com o resultado

export function graphToFlow(g: Graph): { meta: GraphMeta; nodes: FlowNode[]; edges: FlowEdge[] } {
  const missingPosition = g.nodes.some((n) => !n.position);
  const layout = missingPosition ? autoLayout(g.nodes.map((n) => n.id), g.edges, g.entry) : undefined;

  const nodes: FlowNode[] = g.nodes.map((n) => {
    const { position, ...spec } = n;
    return {
      id: n.id,
      type: "malha",
      position: layout?.get(n.id) ?? position ?? { x: 0, y: 0 },
      data: { spec: spec as GraphNode },
    };
  });
  const edges: FlowEdge[] = g.edges.map((e) => ({
    id: e.id,
    source: e.from,
    target: e.to,
    label: e.label,
    data: { condition: e.condition, ...(e.kind ? { kind: e.kind } : {}) },
  }));
  return { meta: { id: g.id, name: g.name, description: g.description, entry: g.entry, limits: g.limits, ...(g.annotations?.length ? { annotations: g.annotations } : {}) }, nodes, edges };
}

/** Monta o objeto no formato do schema (ainda não validado). A ordem de `edges` é a prioridade. */
export function flowToGraphInput(meta: GraphMeta, nodes: FlowNode[], edges: FlowEdge[]): unknown {
  return {
    version: GRAPH_SCHEMA_VERSION,
    id: meta.id,
    name: meta.name,
    description: meta.description || undefined,
    entry: meta.entry,
    limits: meta.limits,
    annotations: meta.annotations?.length ? meta.annotations : undefined,
    nodes: nodes.map((n) => ({
      ...n.data.spec,
      position: { x: Math.round(n.position.x), y: Math.round(n.position.y) },
    })),
    edges: edges.map((e) => ({
      id: e.id,
      from: e.source,
      to: e.target,
      label: e.label || undefined,
      condition: e.data?.condition,
      kind: e.data?.kind,
    })),
  };
}

export type Validation = { ok: true; graph: Graph } | { ok: false; issues: string[] };

export function validateGraph(input: unknown): Validation {
  const res = GraphSchema.safeParse(input);
  if (res.success) return { ok: true, graph: res.data };

  const raw = input as { nodes?: Array<{ id?: string }>; edges?: Array<{ id?: string }> };
  const issues = res.error.issues.map((issue) => {
    const [root, index, ...rest] = issue.path;
    const where = rest.length ? ` (${rest.map(String).join(".")})` : "";
    if (root === "nodes" && typeof index === "number")
      return t('Nó "{id}"{where}: {message}', { id: raw.nodes?.[index]?.id ?? index, where, message: issue.message });
    if (root === "edges" && typeof index === "number")
      return t('Aresta "{id}"{where}: {message}', { id: raw.edges?.[index]?.id ?? index, where, message: issue.message });
    return `${issue.path.map(String).join(".") || t("Grafo")}: ${issue.message}`;
  });
  return { ok: false, issues };
}

// ── Layout ──────────────────────────────────────────────────────────────

/** Colunas por distância (BFS) a partir da entrada; nós inalcançáveis vêm depois. */
export function autoLayout(
  ids: string[],
  edges: Array<{ from: string; to: string }>,
  entry: string,
): Map<string, { x: number; y: number }> {
  const out = new Map<string, string[]>();
  for (const e of edges) out.set(e.from, [...(out.get(e.from) ?? []), e.to]);

  const depth = new Map<string, number>();
  const bfs = (start: string, base: number) => {
    const queue: string[] = [start];
    depth.set(start, base);
    while (queue.length) {
      const cur = queue.shift()!;
      for (const next of out.get(cur) ?? []) {
        if (!depth.has(next)) {
          depth.set(next, depth.get(cur)! + 1);
          queue.push(next);
        }
      }
    }
  };
  if (ids.includes(entry)) bfs(entry, 0);
  for (const id of ids) {
    if (!depth.has(id)) bfs(id, depth.size ? Math.max(...depth.values()) + 1 : 0);
  }

  const rows = new Map<number, number>();
  const pos = new Map<string, { x: number; y: number }>();
  for (const id of ids) {
    const d = depth.get(id) ?? 0;
    const row = rows.get(d) ?? 0;
    rows.set(d, row + 1);
    pos.set(id, { x: d * COL_WIDTH, y: row * ROW_HEIGHT });
  }
  return pos;
}

// ── Fábricas e ids ──────────────────────────────────────────────────────

export function uniqueId(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) if (!used.has(`${base}-${i}`)) return `${base}-${i}`;
}

export function newNodeSpec(type: NodeType, id: string): GraphNode {
  switch (type) {
    case "agent":
      return {
        id,
        type,
        label: t("Novo agente"),
        role: t("agente"),
        systemPrompt: "",
        allowedTools: ["Read", "Glob", "Grep"],
        // Novos agentes perguntam antes de usar o que não foi liberado.
        permissionMode: "manual",
      };
    case "command":
      return { id, type, label: t("Comando"), command: "node --test", timeoutMs: 120000 };
    case "check":
      return {
        id,
        type,
        label: t("Verificação"),
        checks: [{ kind: "tests" }, { kind: "types" }, { kind: "lint" }, { kind: "secrets" }],
        compare: true,
        failOn: "worse",
      };
    case "router":
      return { id, type, label: t("Decisão") };
    case "gate":
      return { id, type, label: t("Aprovação"), prompt: t("Aprovar para continuar?") };
    case "end":
      return { id, type, label: t("Fim"), outcome: "success" };
    case "fork":
      return { id, type, label: t("Dividir"), isolate: true };
    case "join":
      return { id, type, label: t("Juntar") };
    case "chat":
      return { id, type, label: t("Chat"), instructions: "", memory: true, readFiles: true };
    case "trigger":
      return { id, type, label: t("Gatilho"), kind: "schedule", task: "", cwd: "", isolate: true, scheduleMode: "daily", time: "09:00", days: [1, 2, 3, 4, 5] };
  }
}

// ── Arestas: prioridade e legenda ───────────────────────────────────────

export function describeCondition(c: EdgeCondition | undefined): string {
  if (!c) return t("sempre");
  return `${c.path} = ${JSON.stringify(c.equals)}`;
}

/** Posição (1-based) da aresta entre as saídas do mesmo nó de origem, na ordem de avaliação. */
export function edgePriority(edges: FlowEdge[], edgeId: string): { index: number; total: number } {
  const edge = edges.find((e) => e.id === edgeId);
  if (!edge) return { index: 0, total: 0 };
  // Ligações "pode chamar" não disputam a vez: quem chama decide.
  const siblings = edges.filter((e) => e.source === edge.source && isCallEdge(e) === isCallEdge(edge));
  return { index: siblings.findIndex((e) => e.id === edgeId) + 1, total: siblings.length };
}

/**
 * Texto exibido sobre a aresta: prioridade (se houver irmãs), rótulo e condição.
 * Saídas de um fork (`forks`) são todas seguidas em paralelo: não têm prioridade nem "senão".
 */
export function edgeCaption(edges: FlowEdge[], edge: FlowEdge, forks?: ReadonlySet<string>): string {
  if (isCallEdge(edge)) return typeof edge.label === "string" && edge.label ? edge.label : t("pode chamar");
  if (forks?.has(edge.source)) return typeof edge.label === "string" && edge.label ? edge.label : t("paralelo");
  const { index, total } = edgePriority(edges, edge.id);
  const parts: string[] = [];
  if (total > 1) parts.push(`#${index}`);
  if (typeof edge.label === "string" && edge.label) parts.push(edge.label);
  if (edge.data?.condition) parts.push(describeCondition(edge.data.condition));
  else if (total > 1) parts.push(t("senão"));
  return parts.join(" · ");
}

/** A ligação de volta de cada revisão (`review` do agente): só para desenhar, nunca vai para o arquivo. */
export function reviewEdges(nodes: FlowNode[]): FlowEdge[] {
  const ids = new Set(nodes.map((n) => n.id));
  return nodes.flatMap((n): FlowEdge[] => {
    const spec = n.data.spec;
    if (spec.type !== "agent" || !spec.review || !ids.has(spec.review.returnTo) || spec.review.returnTo === n.id) return [];
    const rounds = spec.review.maxRounds ?? REVIEW_DEFAULT_ROUNDS;
    return [
      {
        id: reviewEdgeId(n.id),
        source: n.id,
        target: spec.review.returnTo,
        label: rounds === 1 ? t("reprovado: corrigir (1 vez)") : t("reprovado: corrigir (até {n}×)", { n: rounds }),
        selectable: false,
        deletable: false,
        focusable: false,
        data: { review: true },
      },
    ];
  });
}

/** Marca as arestas que voltam (alvo não está à frente da origem) e dá a cada uma a sua pista. */
export function markBackEdges(nodes: FlowNode[], edges: FlowEdge[]): FlowEdge[] {
  const x = new Map(nodes.map((n) => [n.id, n.position.x]));
  let lane = 0;
  return edges.map((e) => {
    const back = (x.get(e.target) ?? 0) <= (x.get(e.source) ?? 0);
    return { ...e, data: { ...e.data, back, lane: back ? lane++ : undefined } };
  });
}

/** Troca a aresta com a vizinha de mesma origem, mudando a prioridade. Devolve nova lista. */
export function moveEdgePriority(edges: FlowEdge[], edgeId: string, dir: -1 | 1): FlowEdge[] {
  const edge = edges.find((e) => e.id === edgeId);
  if (!edge) return edges;
  const siblings = edges.filter((e) => e.source === edge.source && isCallEdge(e) === isCallEdge(edge));
  const at = siblings.findIndex((e) => e.id === edgeId);
  const other = siblings[at + dir];
  if (!other) return edges;
  const next = [...edges];
  const i = next.findIndex((e) => e.id === edge.id);
  const j = next.findIndex((e) => e.id === other.id);
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}

// ── Valor de condição digitado no inspetor ──────────────────────────────

export type ConditionValueType = "boolean" | "string" | "number" | "null";

export function conditionValueType(v: EdgeCondition["equals"]): ConditionValueType {
  return v === null ? "null" : (typeof v as ConditionValueType);
}

export function parseConditionValue(type: ConditionValueType, text: string): EdgeCondition["equals"] {
  switch (type) {
    case "boolean":
      return text === "true";
    case "number": {
      const n = Number(text);
      return Number.isFinite(n) ? n : 0;
    }
    case "null":
      return null;
    case "string":
      return text;
  }
}
