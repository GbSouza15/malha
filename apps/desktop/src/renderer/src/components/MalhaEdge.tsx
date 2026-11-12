import { BaseEdge, EdgeLabelRenderer, getBezierPath, getSmoothStepPath, getStraightPath, useReactFlow, useStore, type EdgeProps } from "@xyflow/react";
import { Pencil, Trash2 } from "lucide-react";
import { Fan } from "./NodeFan";
import type { FlowEdge } from "../lib/flow";
import { useUi, type EdgeStyle } from "../state/ui";
import { t } from "../lib/i18n";

/** Caminho em segmentos retos passando pelos pontos, com cantos arredondados de `radius` (0 = canto vivo). */
export function polyline(points: Array<[number, number]>, radius: number): string {
  let d = `M ${points[0]![0]} ${points[0]![1]}`;
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i]!;
    const next = points[i + 1];
    if (!next || radius <= 0) {
      d += ` L ${x} ${y}`;
      continue;
    }
    const [px, py] = points[i - 1]!;
    const [nx, ny] = next;
    // O raio não passa da metade de nenhum dos dois segmentos que se encontram no canto.
    const r = Math.min(radius, Math.hypot(x - px, y - py) / 2, Math.hypot(nx - x, ny - y) / 2);
    const inX = x - (Math.sign(x - px) * r || 0);
    const inY = y - (Math.sign(y - py) * r || 0);
    const outX = x + (Math.sign(nx - x) * r || 0);
    const outY = y + (Math.sign(ny - y) * r || 0);
    d += ` L ${inX} ${inY} Q ${x} ${y} ${outX} ${outY}`;
  }
  return d;
}

/**
 * Arestas que voltam (alvo à esquerda da origem, típicas de loops dev ⇄ revisor) seriam desenhadas
 * por cima das de avanço e ficariam invisíveis. Elas passam por baixo dos nós, cada uma numa
 * "pista" (`lane`) para não se sobreporem.
 */
export function edgePath(style: EdgeStyle, p: Pick<EdgeProps<FlowEdge>, "sourceX" | "sourceY" | "targetX" | "targetY" | "sourcePosition" | "targetPosition" | "data">): [string, number, number] {
  const { sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data } = p;
  if (!data?.back) {
    if (style === "straight") {
      const [path, x, y] = getStraightPath({ sourceX, sourceY, targetX, targetY });
      return [path, x, y];
    }
    if (style === "step") {
      const [path, x, y] = getSmoothStepPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, borderRadius: 12, offset: 28 });
      return [path, x, y];
    }
    const [path, x, y] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });
    return [path, x, y];
  }

  const depth = 110 + (data.lane ?? 0) * 42;
  if (style === "curved") {
    const path = `M ${sourceX} ${sourceY} C ${sourceX + 80} ${sourceY + depth}, ${targetX - 80} ${targetY + depth}, ${targetX} ${targetY}`;
    // Ponto médio da cúbica (t = 0,5): x é a média; y desce 3/4 da profundidade.
    return [path, (sourceX + targetX) / 2, (sourceY + targetY) / 2 + depth * 0.75];
  }
  // Sai pela direita, desce para baixo dos dois blocos, volta e entra pela esquerda.
  const bottom = Math.max(sourceY, targetY) + depth;
  const out = 24;
  const points: Array<[number, number]> = [
    [sourceX, sourceY],
    [sourceX + out, sourceY],
    [sourceX + out, bottom],
    [targetX - out, bottom],
    [targetX - out, targetY],
    [targetX, targetY],
  ];
  return [polyline(points, style === "step" ? 10 : 0), (sourceX + targetX) / 2, bottom];
}

/** Editar ou apagar a ligação selecionada: meia-roda no meio dela, do mesmo tamanho em qualquer zoom. */
function EdgeFan({ id, x, y }: { id: string; x: number; y: number }) {
  const zoom = useStore((s) => s.transform[2]);
  const { deleteElements, setEdges } = useReactFlow();
  const open = useUi((s) => s.editing === null && !s.pipelinePanelOpen);
  const alone = useStore((s) => s.edges.filter((e) => e.selected).length === 1 && !s.nodes.some((n) => n.selected));
  if (!open || !alone) return null;
  const close = () => setEdges((es) => es.map((e) => (e.selected ? { ...e, selected: false } : e)));
  return (
    <EdgeLabelRenderer>
      <div className="edge-fan nodrag nopan" style={{ transform: `translate(${x}px, ${y - 6 / zoom}px) translate(-50%, -100%) scale(${1 / zoom})` }}>
        <Fan
          label={t("ligação")}
          onClose={close}
          actions={[
            { key: "edit", label: t("Editar"), icon: Pencil, run: () => useUi.getState().setEditing({ kind: "edge", id }), hint: t("Condição, rótulo e tipo (ou dê dois cliques na ligação)") },
            { key: "delete", label: t("Apagar"), icon: Trash2, danger: true, run: () => void deleteElements({ edges: [{ id }] }) },
          ]}
        />
      </div>
    </EdgeLabelRenderer>
  );
}

export function MalhaEdge(props: EdgeProps<FlowEdge>) {
  const style = useUi((s) => s.edgeStyle);
  const [path, labelX, labelY] = edgePath(style, props);
  const { id, label, markerEnd, interactionWidth, selected } = props;
  return (
    <>
      <BaseEdge id={id} path={path} labelX={labelX} labelY={labelY} label={label} markerEnd={markerEnd} interactionWidth={interactionWidth} />
      {selected && <EdgeFan id={id} x={labelX} y={labelY} />}
    </>
  );
}
