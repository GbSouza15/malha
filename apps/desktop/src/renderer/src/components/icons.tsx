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
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 28 28" aria-hidden>
      <rect width="28" height="28" rx="4" fill="var(--accent)" />
      <g stroke="var(--accent-text)" strokeWidth="1.8" strokeLinecap="round" opacity="0.9">
        <path d="M10.5 6.5v15M17.5 6.5v15M6.5 10.5h15M6.5 17.5h15" />
      </g>
      <g fill="var(--accent-text)">
        <circle cx="10.5" cy="10.5" r="2.4" />
        <circle cx="17.5" cy="17.5" r="2.4" />
        <circle cx="17.5" cy="10.5" r="1.5" />
        <circle cx="10.5" cy="17.5" r="1.5" />
      </g>
    </svg>
  );
}
