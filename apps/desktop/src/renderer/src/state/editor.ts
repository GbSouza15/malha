import {
  applyEdgeChanges,
  applyNodeChanges,
  type Connection,
  type EdgeChange,
  type NodeChange,
} from "@xyflow/react";
import { create } from "zustand";
import type { Annotation, Graph, GraphNode } from "@malha/graph-schema";
import {
  autoLayout,
  DEFAULT_LIMITS,
  graphToFlow,
  moveEdgePriority,
  newNodeSpec,
  uniqueId,
  type EdgeCondition,
  type FlowEdge,
  type FlowNode,
  type GraphMeta,
  type NodeType,
} from "../lib/flow";
import { t } from "../lib/i18n";
import { upgradeLegacyReviews } from "../lib/legacyReview";
import { useUi } from "./ui";

export interface CloudLink {
  id: string;
  version: number;
}

interface EditorState {
  meta: GraphMeta;
  nodes: FlowNode[];
  edges: FlowEdge[];
  filePath: string | null;
  /** Quando o documento veio da nuvem (ou já foi salvo lá): qual pipeline e qual versão ele viu por último. */
  cloud: CloudLink | null;
  dirty: boolean;
  /** Sobe a cada documento novo/aberto; o canvas usa para reenquadrar a vista. */
  revision: number;

  newGraph(): void;
  /** `cleaned`: revisores cuja ligação comum de volta já foi tirada antes de validar (só para o aviso). */
  loadGraph(graph: Graph, path: string | null, cloud?: CloudLink | null, cleaned?: string[]): void;
  markSaved(path: string): void;
  markCloudSaved(cloud: CloudLink): void;

  onNodesChange(changes: NodeChange<FlowNode>[]): void;
  onEdgesChange(changes: EdgeChange<FlowEdge>[]): void;
  onConnect(c: Connection): void;

  addNode(type: NodeType, position: { x: number; y: number }): void;
  /** Uma etapa que chama um agente salvo. */
  addAgentStep(agent: { id: string; name: string }, position: { x: number; y: number }): void;
  updateNode(id: string, fn: (spec: GraphNode) => GraphNode): void;
  /** Devolve uma mensagem de erro se o novo id for inválido. */
  renameNode(oldId: string, newId: string): string | null;
  setEntry(id: string): void;
  /** Cópia da etapa ao lado, sem as ligações; fica selecionada. */
  duplicateNode(id: string): void;

  updateEdge(id: string, patch: { label?: string; condition?: EdgeCondition | null; kind?: "call" | null }): void;
  moveEdge(id: string, dir: -1 | 1): void;

  clearSelection(): void;
  /** Seleciona uma só etapa (a busca usa). */
  selectOnly(id: string): void;

  /** Anotações selecionadas no canvas. */
  annSelected: string[];
  setAnnSelected(ids: string[]): void;
  addAnnotation(a: Annotation): void;
  updateAnnotation(id: string, patch: Record<string, unknown>): void;
  removeAnnotations(ids: string[]): void;

  updateMeta(patch: Partial<Omit<GraphMeta, "limits">> & { limits?: Partial<GraphMeta["limits"]> }): void;
  organize(): void;
}

function blankGraph(): { meta: GraphMeta; nodes: FlowNode[]; edges: FlowEdge[] } {
  const dev = newNodeSpec("agent", "dev");
  const fim = newNodeSpec("end", "fim");
  return {
    meta: { id: "novo-pipeline", name: t("Novo pipeline"), entry: "dev", limits: { ...DEFAULT_LIMITS } },
    nodes: [
      { id: "dev", type: "malha", position: { x: 0, y: 0 }, data: { spec: dev } },
      { id: "fim", type: "malha", position: { x: 400, y: 0 }, data: { spec: fim } },
    ],
    edges: [{ id: "dev-fim", source: "dev", target: "fim", data: {} }],
  };
}

/** Mudanças que o usuário percebe como edição (seleção e medição de tamanho não sujam o documento). */
const isEdit = (c: { type: string }) => c.type !== "select" && c.type !== "dimensions";

export const useEditor = create<EditorState>((set, get) => ({
  ...blankGraph(),
  filePath: null,
  cloud: null,
  dirty: false,
  revision: 0,
  annSelected: [],

  newGraph: () => set((s) => ({ ...blankGraph(), annSelected: [], filePath: null, cloud: null, dirty: false, revision: s.revision + 1 })),
  loadGraph: (original, path, cloud = null, cleaned = []) => {
    // Revisão desenhada à mão (perguntas + Decisão) vira a revisão com volta; fica por salvar, para você decidir.
    const up = upgradeLegacyReviews(original);
    const { graph, converted } = up;
    const duplicates = [...new Set([...cleaned, ...up.duplicates])];
    const changed = converted.length > 0 || duplicates.length > 0;
    set((s) => ({ ...graphToFlow(graph), annSelected: [], filePath: path, cloud, dirty: changed, revision: s.revision + 1 }));
    const notes = [
      ...(converted.length ? [t("{names}: a revisão passou para o jeito novo (sem perguntas nem bloco de decisão).", { names: converted.join(", ") })] : []),
      ...(duplicates.length ? [t("{names}: tirei a ligação comum de volta para quem corrige, que fazia voltar mesmo aprovando. A volta da revisão continua.", { names: duplicates.join(", ") })] : []),
    ];
    if (changed) useUi.getState().notify({ kind: "info", text: `${notes.join(" ")} ${t("Salve para manter.")}` });
  },
  markSaved: (path) => set({ filePath: path, dirty: false }),
  markCloudSaved: (cloud) => set({ cloud, dirty: false }),

  onNodesChange: (changes) => {
    const removed = new Set(changes.flatMap((c) => (c.type === "remove" ? [c.id] : [])));
    set((s) => {
      const nodes = applyNodeChanges(changes, s.nodes);
      let edges = s.edges;
      let { meta } = s;
      if (removed.size) {
        // Aresta não pode apontar para nó que não existe mais.
        edges = edges.filter((e) => !removed.has(e.source) && !removed.has(e.target));
        if (removed.has(meta.entry)) meta = { ...meta, entry: nodes[0]?.id ?? "" };
      }
      return { nodes, edges, meta, dirty: s.dirty || changes.some(isEdit) };
    });
  },

  onEdgesChange: (changes) =>
    set((s) => ({ edges: applyEdgeChanges(changes, s.edges), dirty: s.dirty || changes.some(isEdit) })),

  onConnect: (c) => {
    if (!c.source || !c.target) return;
    const { edges, nodes } = get();
    // Do revisor para quem corrige, a volta já é da revisão (só quando reprova): uma ligação comum voltaria sempre.
    const from = nodes.find((n) => n.id === c.source)?.data.spec;
    if (from?.type === "agent" && from.review?.returnTo === c.target) {
      useUi.getState().notify({ kind: "info", text: t("Não precisa ligar: a revisão já volta para quem corrige quando reprova. Para o caminho de quando aprova, ligue a outra etapa (ou deixe sem ligação para terminar).") });
      return;
    }
    const id = uniqueId(`${c.source}-${c.target}`, edges.map((e) => e.id));
    // Ligar o chat a um segundo bloco forma uma equipe: as ligações do chat viram "pode chamar".
    const fromChat = nodes.find((n) => n.id === c.source)?.data.spec.type === "chat";
    const team = fromChat && edges.some((e) => e.source === c.source);
    const next = team ? edges.map((e) => (e.source === c.source ? { ...e, data: { ...e.data, condition: undefined, kind: "call" as const } } : e)) : edges;
    set({ edges: [...next, { id, source: c.source, target: c.target, data: team ? { kind: "call" } : {} }], dirty: true });
  },

  addNode: (type, position) =>
    set((s) => {
      // Um chat por pipeline.
      if (type === "chat" && s.nodes.some((n) => n.data.spec.type === "chat")) return s;
      const id = uniqueId(type, s.nodes.map((n) => n.id));
      const node: FlowNode = { id, type: "malha", position, data: { spec: newNodeSpec(type, id) }, selected: true };
      return {
        nodes: [...s.nodes.map((n) => ({ ...n, selected: false })), node],
        edges: s.edges.map((e) => ({ ...e, selected: false })),
        // O primeiro nó de um grafo vazio vira a entrada; numa conversa, a entrada é o chat.
        meta: s.nodes.length === 0 || type === "chat" ? { ...s.meta, entry: id } : s.meta,
        dirty: true,
      };
    }),

  addAgentStep: (agent, position) =>
    set((s) => {
      const id = uniqueId("agente", s.nodes.map((n) => n.id));
      const spec: GraphNode = { ...(newNodeSpec("agent", id) as Extract<GraphNode, { type: "agent" }>), label: agent.name, role: agent.name, agentId: agent.id };
      return {
        nodes: [...s.nodes.map((n) => ({ ...n, selected: false })), { id, type: "malha" as const, position, data: { spec }, selected: true }],
        edges: s.edges.map((e) => ({ ...e, selected: false })),
        meta: s.nodes.length === 0 ? { ...s.meta, entry: id } : s.meta,
        dirty: true,
      };
    }),

  updateNode: (id, fn) =>
    set((s) => ({
      nodes: s.nodes.map((n) => (n.id === id ? { ...n, data: { spec: fn(n.data.spec) } } : n)),
      dirty: true,
    })),

  renameNode: (oldId, newId) => {
    const id = newId.trim();
    if (!id) return t("o id não pode ficar vazio");
    if (id === oldId) return null;
    const s = get();
    if (s.nodes.some((n) => n.id === id)) return t('já existe um nó "{id}"', { id });
    set({
      nodes: s.nodes.map((n) => {
        const spec = n.id === oldId ? { ...n.data.spec, id } : n.data.spec;
        // A revisão que devolvia para o nó renomeado continua devolvendo para ele.
        const fixed = spec.type === "agent" && spec.review?.returnTo === oldId ? { ...spec, review: { ...spec.review, returnTo: id } } : spec;
        return fixed === n.data.spec && n.id !== oldId ? n : { ...n, id: n.id === oldId ? id : n.id, data: { spec: fixed } };
      }),
      edges: s.edges.map((e) => ({
        ...e,
        source: e.source === oldId ? id : e.source,
        target: e.target === oldId ? id : e.target,
      })),
      meta: s.meta.entry === oldId ? { ...s.meta, entry: id } : s.meta,
      dirty: true,
    });
    return null;
  },

  setEntry: (id) => set((s) => ({ meta: { ...s.meta, entry: id }, dirty: true })),

  duplicateNode: (id) =>
    set((s) => {
      const src = s.nodes.find((n) => n.id === id);
      if (!src) return {};
      const newId = uniqueId(id.replace(/-\d+$/, ""), s.nodes.map((n) => n.id));
      const spec = { ...structuredClone(src.data.spec), id: newId, label: src.data.spec.label ? t("{label} (cópia)", { label: src.data.spec.label }) : undefined } as GraphNode;
      const copy = { ...src, id: newId, position: { x: src.position.x + 40, y: src.position.y + 60 }, data: { spec }, selected: true };
      return { nodes: [...s.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)), copy], dirty: true };
    }),

  updateEdge: (id, patch) =>
    set((s) => ({
      edges: s.edges.map((e) => {
        if (e.id !== id) return e;
        const next = { ...e };
        if (patch.label !== undefined) next.label = patch.label || undefined;
        if (patch.condition !== undefined) next.data = { ...e.data, condition: patch.condition ?? undefined };
        if (patch.kind !== undefined) {
          const { kind: _old, ...rest } = next.data ?? {};
          // "pode chamar" não tem condição: quem chama decide.
          next.data = patch.kind ? { ...rest, condition: undefined, kind: patch.kind } : rest;
        }
        return next;
      }),
      dirty: true,
    })),

  moveEdge: (id, dir) => set((s) => ({ edges: moveEdgePriority(s.edges, id, dir), dirty: true })),

  clearSelection: () =>
    set((s) => ({
      annSelected: [],
      nodes: s.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)),
      edges: s.edges.map((e) => (e.selected ? { ...e, selected: false } : e)),
    })),

  selectOnly: (id) =>
    set((s) => ({
      annSelected: (s.meta.annotations ?? []).some((a) => a.id === id) ? [id] : [],
      nodes: s.nodes.map((n) => (n.selected === (n.id === id) ? n : { ...n, selected: n.id === id })),
      edges: s.edges.map((e) => (e.selected ? { ...e, selected: false } : e)),
    })),

  setAnnSelected: (annSelected) => set({ annSelected }),

  addAnnotation: (a) =>
    set((s) => ({
      meta: { ...s.meta, annotations: [...(s.meta.annotations ?? []), a] },
      annSelected: [a.id],
      nodes: s.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)),
      dirty: true,
    })),

  updateAnnotation: (id, patch) =>
    set((s) => ({
      meta: { ...s.meta, annotations: (s.meta.annotations ?? []).map((a) => (a.id === id ? ({ ...a, ...patch } as Annotation) : a)) },
      dirty: true,
    })),

  removeAnnotations: (ids) =>
    set((s) => ({
      meta: { ...s.meta, annotations: (s.meta.annotations ?? []).filter((a) => !ids.includes(a.id)) },
      annSelected: s.annSelected.filter((id) => !ids.includes(id)),
      dirty: true,
    })),

  updateMeta: (patch) =>
    set((s) => ({
      meta: { ...s.meta, ...patch, limits: { ...s.meta.limits, ...patch.limits } },
      dirty: true,
    })),

  organize: () =>
    set((s) => {
      const pos = autoLayout(
        s.nodes.map((n) => n.id),
        s.edges.map((e) => ({ from: e.source, to: e.target })),
        s.meta.entry,
      );
      return { nodes: s.nodes.map((n) => ({ ...n, position: pos.get(n.id) ?? n.position })), dirty: true };
    }),
}));
