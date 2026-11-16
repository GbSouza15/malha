import type { Mood } from "./mood";

/**
 * O personagem do entalhe é a própria marca do Malha (a trama 2×2 com os pontos de cruzamento), desenhada em linhas
 * claras sobre o preto, do tamanho do texto, e animada pelo humor: parada, os pontos respiram um de cada vez;
 * trabalhando, os pontos giram pela trama (tecendo); esperando você, fica âmbar e dá pulinhos; terminou bem, dá uma
 * volta; falhou, fica vermelha e os pontos caem; com música, as linhas dançam; parada há muito tempo, cochila.
 * As animações estão em notch.css.
 */
export function Mark({ mood, size = 16 }: { mood: Mood; size?: number }) {
  return (
    <svg className={`mark mark-${mood}`} width={size} height={size} viewBox="0 0 18 18" aria-hidden>
      <g className="mark-lines" strokeWidth="1.6" strokeLinecap="round">
        <line className="mark-v1" x1="6.5" y1="3" x2="6.5" y2="15" />
        <line className="mark-v2" x1="11.5" y1="3" x2="11.5" y2="15" />
        <line className="mark-h1" x1="3" y1="6.5" x2="15" y2="6.5" />
        <line className="mark-h2" x1="3" y1="11.5" x2="15" y2="11.5" />
      </g>
      <g className="mark-dots">
        <circle className="mark-dot d1" cx="6.5" cy="6.5" r="2" />
        <circle className="mark-dot d2" cx="11.5" cy="11.5" r="2" />
        <circle className="mark-dot d3" cx="11.5" cy="6.5" r="1.3" />
        <circle className="mark-dot d4" cx="6.5" cy="11.5" r="1.3" />
      </g>
      {mood === "sleep" && (
        <text className="mark-z" x="15" y="4">
          z
        </text>
      )}
    </svg>
  );
}
