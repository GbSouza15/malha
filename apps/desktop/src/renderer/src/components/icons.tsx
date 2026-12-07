import { useId } from "react";
import { Bot, Flag, GitFork, GitMerge, Hand, MessagesSquare, ShieldCheck, Signpost, SquareTerminal, Zap, type LucideIcon } from "lucide-react";
import type { NodeType } from "../lib/flow";

export const NODE_ICON: Record<NodeType, LucideIcon> = {
  agent: Bot,
  command: SquareTerminal,
  check: ShieldCheck,
  router: Signpost,
  gate: Hand,
  fork: GitFork,
  join: GitMerge,
  end: Flag,
  chat: MessagesSquare,
  trigger: Zap,
};

/** Ícone do tipo de etapa num quadradinho com a cor do tipo. */
export function NodeIcon({ type, size = 16 }: { type: NodeType; size?: number }) {
  const Icon = NODE_ICON[type];
  return (
    <span className={`type-icon type-${type}`} aria-hidden>
      <Icon size={size} strokeWidth={2} />
    </span>
  );
}

/** Marca da Malha: uma trama 2×2 com os pontos de cruzamento. */
/** A marca do Malha: o sol listrado dos anos 80 que é um "m", sobre a malha em perspectiva. */
export function Logo({ size = 28 }: { size?: number }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 64 64" aria-hidden>
      <defs>
        <linearGradient id={`${id}bg`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#2a2257" />
          <stop offset="1" stopColor="#0b0f1e" />
        </linearGradient>
        <linearGradient id={`${id}sun`} gradientUnits="userSpaceOnUse" x1="0" y1="14" x2="0" y2="41">
          <stop offset="0" stopColor="#ffc46b" />
          <stop offset="0.5" stopColor="#ec7a52" />
          <stop offset="1" stopColor="#d94c7f" />
        </linearGradient>
        <mask id={`${id}m`} maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64">
          <rect width="64" height="64" fill="#fff" />
          <path d="M18 42V29.5a4.5 4.5 0 0 1 9 0V42zM37 42V29.5a4.5 4.5 0 0 1 9 0V42z" />
          <rect y="33" width="64" height="2" />
          <rect y="37.5" width="64" height="2.5" />
        </mask>
        <clipPath id={`${id}tile`}>
          <rect width="64" height="64" rx="14" />
        </clipPath>
      </defs>
      <rect width="64" height="64" rx="14" fill={`url(#${id}bg)`} />
      <path d="M6 41a26 26 0 0 1 52 0z" fill={`url(#${id}sun)`} mask={`url(#${id}m)`} />
      <g stroke="#b25cd9" strokeWidth="2" fill="none" clipPath={`url(#${id}tile)`}>
        <path d="M4 46H60M4 53H60M32 42V64M24 42L8 64M40 42L56 64" />
      </g>
      <path d="M4 41H60" stroke="#ffc46b" strokeWidth="2" />
    </svg>
  );
}
