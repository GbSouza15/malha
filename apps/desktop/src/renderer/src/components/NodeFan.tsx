import { NodeToolbar, Position, useInternalNode, useReactFlow, useStore } from "@xyflow/react";
import { Copy, Flag, MessagesSquare, Pencil, Play, Trash2, X, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { t } from "../lib/i18n";

// O leque que abre ao clicar num bloco: meia-roda por cima dele, uma fatia por ação.

export interface FanAction {
  key: string;
  label: string;
  icon: LucideIcon;
  run(): void;
  danger?: boolean;
  disabled?: boolean;
  hint?: string;
}

const R = 132; // raio de fora
const r = 50; // raio de dentro (o miolo com o fechar)
const GAP = 2.2; // graus entre as fatias
const PAD = 6;

const rad = (deg: number) => (deg * Math.PI) / 180;
/**
 * Ponto no arco: 180° é a esquerda, 90° o topo, 0° a direita (y cresce para baixo).
 * Virado (`down`), a meia-roda abre para baixo: o miolo fica em cima e 90° é o ponto mais baixo.
 */
const at = (radius: number, deg: number, down = false): [number, number] => [
  R + PAD + radius * Math.cos(rad(deg)),
  down ? PAD + radius * Math.sin(rad(deg)) : R + PAD - radius * Math.sin(rad(deg)),
];

export function wedgePath(from: number, to: number, outer = R, inner = r, down = false): string {
  const [x1, y1] = at(outer, from, down);
  const [x2, y2] = at(outer, to, down);
  const [x3, y3] = at(inner, to, down);
  const [x4, y4] = at(inner, from, down);
  const large = Math.abs(from - to) > 180 ? 1 : 0;
  const cw = down ? 0 : 1;
  return `M ${x1} ${y1} A ${outer} ${outer} 0 ${large} ${cw} ${x2} ${y2} L ${x3} ${y3} A ${inner} ${inner} 0 ${large} ${1 - cw} ${x4} ${y4} Z`;
}

export function Fan({ actions, onClose, label, down = false }: { actions: FanAction[]; onClose(): void; label: string; down?: boolean }) {
  const [hover, setHover] = useState<string | null>(null);
  const n = actions.length;
  const span = 180 / n;
  const W = 2 * (R + PAD);
  const H = R + PAD + 4;
  return (
    <div className={`fan${down ? " is-down" : ""}`} role="menu" aria-label={t("Ações de {label}", { label })} onMouseDown={(e) => e.stopPropagation()}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
        {actions.map((a, i) => {
          // Da esquerda para a direita: a primeira fatia começa em 180°.
          const from = 180 - i * span - GAP / 2;
          const to = 180 - (i + 1) * span + GAP / 2;
          const mid = (from + to) / 2;
          const [ix, iy] = at((R + r) / 2 + 6, mid, down);
          const on = hover === a.key;
          const act = () => {
            if (!a.disabled) a.run();
          };
          return (
            <g
              key={a.key}
              role="menuitem"
              tabIndex={a.disabled ? -1 : 0}
              aria-label={a.label}
              aria-disabled={a.disabled || undefined}
              data-fan-action={a.key}
              className={`fan-wedge${a.danger ? " is-danger" : ""}${a.disabled ? " is-disabled" : ""}${on ? " is-on" : ""}`}
              onMouseEnter={() => setHover(a.key)}
              onMouseLeave={() => setHover((h) => (h === a.key ? null : h))}
              onClick={act}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  act();
                }
              }}
            >
              <title>{a.hint ?? a.label}</title>
              <path className="fan-shape" d={wedgePath(from, to, R, r, down)} />
              <circle className="fan-chip" cx={ix} cy={iy - 8} r={15} />
              <a.icon className="fan-icon" x={ix - 9} y={iy - 17} width={18} height={18} strokeWidth={2} aria-hidden />
              <text x={ix} y={iy + 22} textAnchor="middle">
                {a.label}
              </text>
            </g>
          );
        })}
        <g className="fan-hub" role="button" tabIndex={0} aria-label={t("Fechar")} onClick={onClose} onKeyDown={(e) => e.key === "Enter" && onClose()}>
          <title>{t("Fechar (Esc)")}</title>
          <path className="fan-shape" d={wedgePath(180, 0, r - 6, 0.01, down)} />
          <X className="fan-icon" x={R + PAD - 8} y={down ? PAD + 10 : R + PAD - 26} width={16} height={16} aria-hidden />
        </g>
      </svg>
    </div>
  );
}

/** O leque de um bloco, por cima dele; some ao arrastar ou com várias etapas selecionadas. */
export function NodeFan({
  nodeId,
  label,
  visible,
  isEntry,
  isAgent,
  hasResult,
  running,
  onEdit,
  onRunStep,
  onConversation,
  onEntry,
  onDuplicate,
}: {
  nodeId: string;
  label: string;
  visible: boolean;
  isEntry: boolean;
  isAgent: boolean;
  hasResult: boolean;
  running: boolean;
  onEdit(): void;
  onRunStep(): void;
  onConversation(): void;
  onEntry(): void;
  onDuplicate(): void;
}) {
  const { deleteElements, setNodes } = useReactFlow();
  // Sem espaço em cima (a barra do canvas fica lá), a meia-roda abre para baixo do bloco.
  const node = useInternalNode(nodeId);
  const ty = useStore((s) => s.transform[1]);
  const zoom = useStore((s) => s.transform[2]);
  const down = (node?.internals.positionAbsolute.y ?? 0) * zoom + ty < R + PAD + 90;
  const close = () => setNodes((ns) => ns.map((n) => (n.selected ? { ...n, selected: false } : n)));

  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key !== "Escape" || el.closest("input, textarea, select") || document.querySelector(".modal-backdrop")) return;
      close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const actions: FanAction[] = [
    { key: "edit", label: t("Editar"), icon: Pencil, run: onEdit, hint: t("Editar a etapa (ou dê dois cliques no bloco)") },
    ...(isAgent
      ? [{ key: "run", label: t("Executar"), icon: Play, run: onRunStep, disabled: running, hint: running ? t("Espere a execução em andamento terminar") : t("Roda só esta etapa") }]
      : []),
    ...(hasResult ? [{ key: "talk", label: t("Conversa"), icon: MessagesSquare, run: onConversation, hint: t("O que recebeu, respondeu e conversou com outros agentes") }] : []),
    {
      key: "entry",
      label: t("Início"),
      icon: Flag,
      run: onEntry,
      disabled: isEntry,
      hint: isEntry
        ? t("Esta já é a etapa de início: ao executar o pipeline, é por ela que ele começa")
        : t("Fazer o pipeline começar por esta etapa: ao executar, ela roda primeiro (no lugar da etapa marcada como início hoje)"),
    },
    { key: "copy", label: t("Duplicar"), icon: Copy, run: onDuplicate },
    { key: "delete", label: t("Apagar"), icon: Trash2, danger: true, run: () => void deleteElements({ nodes: [{ id: nodeId }] }) },
  ];
  return (
    <NodeToolbar isVisible={visible} position={down ? Position.Bottom : Position.Top} offset={-4} className="fan-toolbar">
      <Fan actions={actions} onClose={close} label={label} down={down} />
    </NodeToolbar>
  );
}
