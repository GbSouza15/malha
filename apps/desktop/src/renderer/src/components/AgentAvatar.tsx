import { hueColor, initials, readIcon } from "../lib/monogram";

/**
 * O ícone de um agente ou projeto: as iniciais (ou as letras escolhidas) num quadrado da cor dele.
 * `working` liga o anel âmbar de quem está trabalhando.
 */
export function AgentAvatar({ icon, name, size = 36, working = false, title }: { icon: string; name: string; size?: number; working?: boolean; title?: string }) {
  const { hue, letters } = readIcon(icon);
  const color = hueColor(hue);
  const text = letters ?? (name.trim() ? initials(name) : "");
  const two = [...text].length > 1;
  return (
    <span
      className={`agent-avatar${working ? " working" : ""}`}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      title={title}
      style={{
        width: size,
        height: size,
        fontSize: Math.max(7, Math.round(size * (two ? 0.4 : 0.48))),
        borderRadius: Math.max(3, Math.min(9, Math.round(size * 0.2))),
        ["--av" as string]: color,
      }}
    >
      {text}
    </span>
  );
}
