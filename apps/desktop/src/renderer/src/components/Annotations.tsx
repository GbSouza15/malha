import { NodeResizer, NodeToolbar, Position, type NodeProps } from "@xyflow/react";
import type { Annotation } from "@malha/graph-schema";
import { Trash2 } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { t } from "../lib/i18n";
import { useEditor } from "../state/editor";

// Anotações do canvas: notas, textos, formas e desenhos livres. Só para quem lê o pipeline: o engine ignora.

const NOTE_COLORS = ["#f4c542", "#7bd389", "#7cb7ff", "#f48fb1", "#c3a6ff"];
const INK_COLORS = ["#e8e8ea", "#f4c542", "#7bd389", "#7cb7ff", "#f48fb1", "#ff7a59"];
export const DEFAULT_INK = INK_COLORS[0]!;

export type AnnotationNodeData = { a: Annotation };
type Props = NodeProps & { data: AnnotationNodeData };

function Bar({ a, colors, children }: { a: Annotation; colors: string[]; children?: ReactNode }) {
  const update = useEditor((s) => s.updateAnnotation);
  const remove = useEditor((s) => s.removeAnnotations);
  return (
    <NodeToolbar position={Position.Top} className="ann-bar">
      {colors.map((c) => (
        <button key={c} className={`ann-color${a.color === c ? " on" : ""}`} style={{ background: c }} aria-label={t("Cor {color}", { color: c })} onClick={() => update(a.id, { color: c })} />
      ))}
      {children}
      <button className="icon-btn" onClick={() => remove([a.id])} title={t("Apagar")} aria-label={t("Apagar anotação")}>
        <Trash2 size={14} />
      </button>
    </NodeToolbar>
  );
}

/** Texto editável: `nodrag` deixa selecionar com o mouse, `nowheel` deixa rolar uma nota comprida. */
function Editable({ value, onChange, placeholder, autoGrow }: { value: string; onChange: (v: string) => void; placeholder: string; autoGrow?: boolean }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // Selecionar é para escrever: o cursor já vai para o fim do texto.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Um bloco ainda sem medida fica invisível, e aí não recebe foco: tenta de novo até ele aparecer.
    let frame = 0;
    let tries = 0;
    const focus = () => {
      el.focus();
      if (document.activeElement === el) el.setSelectionRange(el.value.length, el.value.length);
      else if (++tries < 30) frame = requestAnimationFrame(focus);
    };
    focus();
    return () => cancelAnimationFrame(frame);
  }, []);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !autoGrow) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value, autoGrow]);
  return <textarea ref={ref} className="ann-input nodrag nowheel" value={value} placeholder={placeholder} rows={1} spellCheck={false} onChange={(e) => onChange(e.target.value)} aria-label={t("Texto da anotação")} />;
}

export const NoteNode = memo(function NoteNode({ data, selected }: Props) {
  const a = data.a as Extract<Annotation, { type: "note" }>;
  const update = useEditor((s) => s.updateAnnotation);
  return (
    <>
      <NodeResizer isVisible={selected} minWidth={110} minHeight={70} />
      {selected && <Bar a={a} colors={NOTE_COLORS} />}
      <div className="ann-note" style={{ background: a.color ?? NOTE_COLORS[0] }}>
        {selected ? <Editable value={a.text} onChange={(text) => update(a.id, { text })} placeholder={t("Escreva uma nota…")} /> : <div className="ann-text">{a.text || t("Nota vazia")}</div>}
      </div>
    </>
  );
});

const SIZES = [14, 20, 30];
const SIZE_NAMES = [t("Tamanho pequeno"), t("Tamanho médio"), t("Tamanho grande")];
/** Letra curta de cada tamanho (pequeno, médio, grande). */
const SIZE_LETTERS = [t("P"), t("M"), t("G")];

export const TextNode = memo(function TextNode({ data, selected }: Props) {
  const a = data.a as Extract<Annotation, { type: "text" }>;
  const update = useEditor((s) => s.updateAnnotation);
  const size = a.size ?? SIZES[1]!;
  return (
    <>
      {selected && (
        <Bar a={a} colors={INK_COLORS}>
          {SIZES.map((s, i) => (
            <button key={s} className={`ann-size${size === s ? " on" : ""}`} onClick={() => update(a.id, { size: s })} aria-label={SIZE_NAMES[i]}>
              {SIZE_LETTERS[i]}
            </button>
          ))}
        </Bar>
      )}
      <div className="ann-label" style={{ color: a.color ?? DEFAULT_INK, fontSize: size }}>
        {selected ? <Editable autoGrow value={a.text} onChange={(text) => update(a.id, { text })} placeholder={t("Texto")} /> : <div className="ann-text">{a.text || t("Texto")}</div>}
      </div>
    </>
  );
});

export const ShapeNode = memo(function ShapeNode({ data, selected }: Props) {
  const a = data.a as Extract<Annotation, { type: "shape" }>;
  const update = useEditor((s) => s.updateAnnotation);
  const color = a.color ?? DEFAULT_INK;
  const { w, h } = a;
  return (
    <>
      <NodeResizer isVisible={selected} minWidth={40} minHeight={40} />
      {selected && (
        <Bar a={a} colors={INK_COLORS}>
          {(["rect", "ellipse", "diamond"] as const).map((s) => (
            <button key={s} className={`ann-size${a.shape === s ? " on" : ""}`} onClick={() => update(a.id, { shape: s })} aria-label={s === "rect" ? t("Retângulo") : s === "ellipse" ? t("Elipse") : t("Losango")}>
              {s === "rect" ? "▭" : s === "ellipse" ? "◯" : "◇"}
            </button>
          ))}
        </Bar>
      )}
      <svg className="ann-svg" width="100%" height="100%" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden>
        {a.shape === "rect" && <rect x="2" y="2" width={w - 4} height={h - 4} rx="10" fill={`${color}14`} stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />}
        {a.shape === "ellipse" && <ellipse cx={w / 2} cy={h / 2} rx={w / 2 - 2} ry={h / 2 - 2} fill={`${color}14`} stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />}
        {a.shape === "diamond" && <path d={`M${w / 2} 2 L${w - 2} ${h / 2} L${w / 2} ${h - 2} L2 ${h / 2} Z`} fill={`${color}14`} stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />}
      </svg>
    </>
  );
});

/** [x1, y1, x2, y2…] → caminho suave. */
export function drawingPath(points: number[]): string {
  if (points.length < 2) return "";
  let d = `M${points[0]} ${points[1]}`;
  for (let i = 2; i < points.length; i += 2) d += ` L${points[i]} ${points[i + 1]}`;
  return d;
}

export const DrawingNode = memo(function DrawingNode({ data, selected }: Props) {
  const a = data.a as Extract<Annotation, { type: "drawing" }>;
  return (
    <>
      {selected && <Bar a={a} colors={INK_COLORS} />}
      <svg className={`ann-svg${selected ? " is-selected" : ""}`} width={a.w} height={a.h} viewBox={`0 0 ${a.w} ${a.h}`} aria-hidden>
        <path d={drawingPath(a.points)} fill="none" stroke={a.color ?? DEFAULT_INK} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </>
  );
});

export const annotationNodeTypes = { "ann-note": NoteNode, "ann-text": TextNode, "ann-shape": ShapeNode, "ann-drawing": DrawingNode };
