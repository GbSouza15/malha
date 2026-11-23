import {
  Background,
  MarkerType,
  MiniMap,
  ReactFlow,
  useReactFlow,
  type IsValidConnection,
  type NodeChange,
} from "@xyflow/react";
import { isReviewEdgeId, type Annotation } from "@malha/graph-schema";
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { edgeCaption, edgePriority, isCallEdge, markBackEdges, reviewEdges, type FlowEdge } from "../lib/flow";
import { t } from "../lib/i18n";
import { useFitToGraph } from "../lib/useFit";
import { useEditor } from "../state/editor";
import { useRun } from "../state/run";
import { useUi } from "../state/ui";
import { annotationNodeTypes, DEFAULT_INK } from "./Annotations";
import { MalhaEdge } from "./MalhaEdge";
import { MalhaNode } from "./MalhaNode";

const nodeTypes = { malha: MalhaNode, ...annotationNodeTypes };
const NO_ANNOTATIONS: Annotation[] = [];
const isAnn = (id: string) => id.startsWith("ann-");
const annId = () => `ann-${crypto.randomUUID()}`;

/** O lápis: uma camada por cima do canvas que recolhe os pontos enquanto o mouse está apertado. */
function DrawLayer() {
  const { screenToFlowPosition } = useReactFlow();
  const addAnnotation = useEditor((s) => s.addAnnotation);
  const [path, setPath] = useState<Array<{ x: number; y: number }>>([]);
  const screen = useRef<Array<{ x: number; y: number }>>([]);
  const box = useRef<HTMLDivElement>(null);

  const finish = () => {
    const pts = screen.current.map((p) => screenToFlowPosition(p));
    screen.current = [];
    setPath([]);
    if (pts.length < 2) return;
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const pad = 4;
    const x = Math.min(...xs) - pad;
    const y = Math.min(...ys) - pad;
    const points = pts.flatMap((p) => [Math.round((p.x - x) * 10) / 10, Math.round((p.y - y) * 10) / 10]);
    addAnnotation({ id: annId(), type: "drawing", x, y, w: Math.max(...xs) - x + pad, h: Math.max(...ys) - y + pad, points, color: DEFAULT_INK });
    useEditor.getState().setAnnSelected([]); // continua desenhando
  };

  const rel = (e: ReactPointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  return (
    <div
      ref={box}
      className="draw-layer"
      aria-hidden
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        screen.current = [{ x: e.clientX, y: e.clientY }];
        setPath([rel(e)]);
      }}
      onPointerMove={(e) => {
        if (screen.current.length === 0) return;
        screen.current.push({ x: e.clientX, y: e.clientY });
        const p = rel(e);
        setPath((old) => [...old, p]);
      }}
      onPointerUp={finish}
    >
      <svg width="100%" height="100%">
        <polyline points={path.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke={DEFAULT_INK} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

const MINIMAP_COLOR: Record<string, string> = { agent: "var(--agent)", command: "var(--command)", check: "var(--check)", router: "var(--router)", gate: "var(--gate)", fork: "var(--fork)", join: "var(--fork)", end: "var(--end)", chat: "var(--chat)", trigger: "var(--trigger)" };
const edgeTypes = { malha: MalhaEdge };

export function Canvas() {
  const nodes = useEditor((s) => s.nodes);
  const edges = useEditor((s) => s.edges);
  const revision = useEditor((s) => s.revision);
  const onNodesChange = useEditor((s) => s.onNodesChange);
  const onEdgesChange = useEditor((s) => s.onEdgesChange);
  const onConnect = useEditor((s) => s.onConnect);
  const nodeStatus = useRun((s) => s.nodeStatus);
  const setPipelinePanel = useUi((s) => s.setPipelinePanel);
  const tool = useUi((s) => s.canvasTool);
  const setTool = useUi((s) => s.setCanvasTool);
  const minimap = useUi((s) => s.minimap);
  const annotations = useEditor((s) => s.meta.annotations) ?? NO_ANNOTATIONS;
  const annSelected = useEditor((s) => s.annSelected);
  const { screenToFlowPosition } = useReactFlow();
  const fit = useFitToGraph();
  // Texto não tem tamanho guardado: o React Flow mede, e a medida precisa voltar para ele a cada desenho.
  const [measured, setMeasured] = useState<Record<string, { width: number; height: number }>>({});

  const annNodes = useMemo(
    () =>
      annotations.map((a) => ({
        id: a.id,
        type: `ann-${a.type}`,
        position: { x: a.x, y: a.y },
        data: { a },
        selected: annSelected.includes(a.id),
        connectable: false,
        // Por baixo das etapas: uma nota nunca atrapalha clicar numa delas.
        zIndex: -1,
        ...("w" in a ? { width: a.w, height: a.h, measured: { width: a.w, height: a.h } } : measured[a.id] ? { measured: measured[a.id] } : {}),
      })),
    [annotations, annSelected, measured],
  );
  const allNodes = useMemo(() => [...annNodes, ...nodes] as typeof nodes, [annNodes, nodes]);

  // As anotações moram em `meta.annotations`; o resto das mudanças segue o caminho de sempre.
  const handleNodesChange = useCallback(
    (changes: NodeChange<(typeof nodes)[number]>[]) => {
      const ed = useEditor.getState();
      const flow: typeof changes = [];
      let selection: string[] | null = null;
      for (const c of changes) {
        const id = "id" in c ? c.id : c.item.id;
        if (!isAnn(id)) {
          flow.push(c);
          continue;
        }
        if (c.type === "position" && c.position) ed.updateAnnotation(id, { x: c.position.x, y: c.position.y });
        else if (c.type === "remove") ed.removeAnnotations([id]);
        else if (c.type === "select") {
          selection ??= [...ed.annSelected];
          selection = c.selected ? [...new Set([...selection, id])] : selection.filter((x) => x !== id);
        } else if (c.type === "dimensions" && c.dimensions) {
          const size = c.dimensions;
          if (c.setAttributes) ed.updateAnnotation(id, { w: size.width, h: size.height });
          else setMeasured((m) => (m[id]?.width === size.width && m[id]?.height === size.height ? m : { ...m, [id]: size }));
        }
      }
      if (selection) ed.setAnnSelected(selection);
      if (flow.length) onNodesChange(flow);
    },
    [onNodesChange],
  );

  /** Nota, texto e forma: um clique no canvas coloca a anotação ali. */
  const onPaneClick = (e: React.MouseEvent) => {
    setPipelinePanel(false);
    if (tool === "hand" || tool === "select" || tool === "pencil") return;
    const { x, y } = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    const add = useEditor.getState().addAnnotation;
    if (tool === "note") add({ id: annId(), type: "note", x: x - 90, y: y - 60, w: 180, h: 120, text: "", color: "#f4c542" });
    else if (tool === "text") add({ id: annId(), type: "text", x, y: y - 14, text: "", size: 20, color: DEFAULT_INK });
    else add({ id: annId(), type: "shape", shape: tool, x: x - 100, y: y - 70, w: 200, h: 140, color: DEFAULT_INK });
    setTool("hand");
  };

  // Reenquadra ao criar/abrir um documento (o atraso curto espera o painel atingir o tamanho final).
  useEffect(() => {
    const timer = setTimeout(() => fit(150), 60);
    return () => clearTimeout(timer);
  }, [revision, fit]);

  // A legenda (prioridade, rótulo, condição) é derivada; o que fica salvo é só o rótulo do usuário.
  const shownEdges = useMemo<FlowEdge[]>(() => {
    const forks = new Set(nodes.filter((n) => n.data.spec.type === "fork").map((n) => n.id));
    return markBackEdges(nodes, [...edges, ...reviewEdges(nodes)]).map((e) => {
      const parallel = forks.has(e.source);
      if (e.data?.review) {
        // A volta da revisão: montada a partir da etapa do revisor (não é editada nem apagada aqui).
        const active = nodeStatus[e.target] === "running" && nodeStatus[e.source] === "ok";
        return { ...e, type: "malha", markerEnd: { type: MarkerType.ArrowClosed, width: 11, height: 11 }, className: `edge-review${active ? " edge-live" : ""}` };
      }
      // A ligação que levou à etapa que está rodando agora "anda".
      const live = nodeStatus[e.target] === "running" && nodeStatus[e.source] === "ok";
      const call = isCallEdge(e);
      return {
        ...e,
        type: "malha",
        label: edgeCaption(edges, e, forks),
        markerEnd: { type: MarkerType.ArrowClosed, width: 11, height: 11 },
        // Tracejada = "senão": só faz sentido quando há outras saídas competindo com ela.
        // Saídas de fork são todas seguidas (em paralelo): ganham estilo próprio.
        // "Pode chamar": é uma ferramenta de quem está na origem; acende enquanto o chamado trabalha.
        className: call
          ? `edge-call${nodeStatus[e.target] === "running" ? " is-active" : ""}`
          : live
          ? "edge-live"
          : parallel
            ? "edge-parallel"
            : !e.data?.condition && edgePriority(edges, e.id).total > 1
              ? "edge-else"
              : undefined,
      };
    });
  }, [nodes, edges, nodeStatus]);

  // Nó "fim" não tem saída; nada entra num gatilho, que é só um começo.
  const isValidConnection = useCallback<IsValidConnection<FlowEdge>>(
    (c) => nodes.find((n) => n.id === c.source)?.data.spec.type !== "end" && nodes.find((n) => n.id === c.target)?.data.spec.type !== "trigger",
    [nodes],
  );

  return (
    <div className={`canvas tool-${tool}`}>
      <ReactFlow
        nodes={allNodes}
        edges={shownEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={handleNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        isValidConnection={isValidConnection}
        onPaneClick={onPaneClick}
        onNodeDoubleClick={(_, n) => {
          if (n.type === "malha") useUi.getState().setEditing({ kind: "node", id: n.id });
        }}
        onEdgeDoubleClick={(_, e) => useUi.getState().setEditing(isReviewEdgeId(e.id) ? { kind: "node", id: e.source } : { kind: "edge", id: e.id })}
        selectionOnDrag={tool === "select"}
        panOnDrag={tool === "select" ? [1, 2] : true}
        deleteKeyCode={["Backspace", "Delete"]}
        colorMode="system"
        minZoom={0.2}
        maxZoom={1.6}
        fitView
      >
        <Background gap={20} size={1.6} />
        {minimap && (
          <MiniMap
            pannable
            zoomable
            position="bottom-left"
            className="canvas-minimap"
            aria-label={t("Mapa do pipeline")}
            nodeColor={(n) => {
              const spec = (n.data as { spec?: { type?: string } }).spec;
              return spec?.type ? (MINIMAP_COLOR[spec.type] ?? "var(--edge)") : "transparent";
            }}
          />
        )}
      </ReactFlow>
      {tool === "pencil" && <DrawLayer />}
    </div>
  );
}
