import { Copy, Download, Maximize2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { bridge } from "../lib/bridge";
import { parseDiagram, type Scene, type SceneShape } from "../lib/diagram";
import { t } from "../lib/i18n";
import { useUi } from "../state/ui";

// Um bloco ```mermaid da resposta, desenhado. O desenho sai de elementos do React (nada de HTML do texto); o que não
// dá para desenhar aparece como código, com o aviso.

const LINE_H = 16;

function Shape({ s }: { s: SceneShape }) {
  const cx = s.x + s.w / 2;
  const cy = s.y + s.h / 2;
  const body =
    s.kind === "diamond" ? (
      <polygon className="dg-box" points={`${cx},${s.y} ${s.x + s.w},${cy} ${cx},${s.y + s.h} ${s.x},${cy}`} />
    ) : s.kind === "circle" ? (
      <circle className="dg-box" cx={cx} cy={cy} r={s.w / 2} />
    ) : (
      <rect className={s.kind === "participant" ? "dg-box dg-actor" : "dg-box"} x={s.x} y={s.y} width={s.w} height={s.h} rx={s.kind === "stadium" ? s.h / 2 : s.kind === "round" ? 10 : 6} />
    );
  const first = cy - ((s.lines.length - 1) * LINE_H) / 2 + 4;
  return (
    <g>
      {body}
      {s.lines.map((l, i) => (
        <text key={i} className="dg-text" x={cx} y={first + i * LINE_H} textAnchor="middle">
          {l}
        </text>
      ))}
    </g>
  );
}

/** O SVG da cena. `id` separa as pontas de seta de cada diagrama na página. */
function SceneSvg({ scene, id, label }: { scene: Scene; id: string; label: string }) {
  return (
    <svg className="dg-svg" viewBox={`0 0 ${scene.width} ${scene.height}`} width={scene.width} role="img" aria-label={label} xmlns="http://www.w3.org/2000/svg">
      <defs>
        <marker id={`${id}-a`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M0 0L10 5L0 10z" className="dg-head" />
        </marker>
      </defs>
      {scene.lines.map((l, i) => (
        <path key={i} d={l.d} className={`dg-line${l.dashed ? " dashed" : ""}${l.thick ? " thick" : ""}${l.guide ? " guide" : ""}`} markerEnd={l.arrow ? `url(#${id}-a)` : undefined} />
      ))}
      {scene.shapes.map((s, i) => (
        <Shape key={i} s={s} />
      ))}
      {scene.labels.map((l, i) => (
        <g key={i}>
          {l.bg && <rect className="dg-label-bg" x={l.x - (l.text.length * 6.6) / 2 - 4} y={l.y - 12} width={l.text.length * 6.6 + 8} height={16} rx={3} />}
          <text className={`dg-text small${l.muted ? " muted" : ""}`} x={l.x} y={l.y} textAnchor={l.anchor}>
            {l.text}
          </text>
        </g>
      ))}
    </svg>
  );
}

let seq = 0;

/** Cores fixas no arquivo salvo (fora do app não há as variáveis do tema). */
const SAVE_STYLE =
  ".dg-box{fill:#1a1a1a;stroke:#3a3a3a}.dg-text{fill:#ededed;font:13px sans-serif}.dg-text.small{font-size:12px;fill:#d4d4d4}.dg-text.muted{fill:#8a8a8a}" +
  ".dg-line{fill:none;stroke:#a3a3a3;stroke-width:1.2}.dg-line.dashed{stroke-dasharray:5 4}.dg-line.thick{stroke-width:2.4}.dg-line.guide{stroke:#3a3a3a;stroke-dasharray:3 4}" +
  ".dg-head{fill:#a3a3a3}.dg-label-bg{fill:#121212}";

export function Diagram({ code }: { code: string }) {
  const scene = useMemo(() => parseDiagram(code), [code]);
  const [view, setView] = useState<"draw" | "code">("draw");
  const [big, setBig] = useState(false);
  const notify = useUi((s) => s.notify);
  const id = useMemo(() => `dg${++seq}`, []);
  const ref = useRef<HTMLDivElement>(null);
  const kind = scene?.kind === "sequence" ? t("sequência") : t("fluxograma");
  const label = t("Diagrama: {kind}", { kind });

  useEffect(() => {
    if (!big) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setBig(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [big]);

  const save = async () => {
    const svg = ref.current?.querySelector("svg");
    if (!svg) return;
    const copy = svg.cloneNode(true) as SVGSVGElement;
    const style = document.createElementNS("http://www.w3.org/2000/svg", "style");
    style.textContent = SAVE_STYLE;
    copy.insertBefore(style, copy.firstChild);
    copy.setAttribute("style", "background:#121212");
    try {
      if (await bridge.files.saveSvg(t("diagrama"), copy.outerHTML)) notify({ kind: "info", text: t("Diagrama salvo.") });
    } catch (err) {
      notify({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  };

  if (!scene) {
    return (
      <div className="dg">
        <div className="dg-head-row">
          <span className="dg-title">{t("Diagrama")}</span>
          <span className="muted small">{t("Este tipo de diagrama ainda não é desenhado: veja o código.")}</span>
        </div>
        <pre className="md-code dg-code">
          <code>{code}</code>
        </pre>
      </div>
    );
  }
  return (
    <figure className="dg" ref={ref}>
      <div className="dg-head-row">
        <span className="dg-title">{label}</span>
        <span className="dg-spacer" />
        <div className="seg dg-seg" role="radiogroup" aria-label={t("Ver o diagrama como")}>
          <button role="radio" aria-checked={view === "draw"} className={view === "draw" ? "on" : ""} onClick={() => setView("draw")}>
            {t("Desenho")}
          </button>
          <button role="radio" aria-checked={view === "code"} className={view === "code" ? "on" : ""} onClick={() => setView("code")}>
            {t("Código")}
          </button>
        </div>
        <button className="icon-btn" title={t("Copiar o código do diagrama")} aria-label={t("Copiar o código do diagrama")} onClick={() => void navigator.clipboard.writeText(code).then(() => notify({ kind: "info", text: t("Copiado.") }))}>
          <Copy size={13} aria-hidden />
        </button>
        <button className="icon-btn" title={t("Salvar como SVG")} aria-label={t("Salvar como SVG")} onClick={() => void save()} disabled={view !== "draw"}>
          <Download size={13} aria-hidden />
        </button>
        <button className="icon-btn" title={t("Ampliar")} aria-label={t("Ampliar")} onClick={() => setBig(true)}>
          <Maximize2 size={13} aria-hidden />
        </button>
      </div>
      {view === "draw" ? (
        <div className="dg-canvas">
          <SceneSvg scene={scene} id={id} label={label} />
        </div>
      ) : (
        <pre className="md-code dg-code">
          <code>{code}</code>
        </pre>
      )}
      {big && (
        <div className="modal-backdrop dg-big" onMouseDown={(e) => e.target === e.currentTarget && setBig(false)}>
          <div className="dg-big-box" role="dialog" aria-modal="true" aria-label={label}>
            <div className="dg-head-row">
              <span className="dg-title">{label}</span>
              <span className="dg-spacer" />
              <button className="icon-btn" aria-label={t("Fechar")} title={t("Fechar")} onClick={() => setBig(false)}>
                <X size={14} aria-hidden />
              </button>
            </div>
            <div className="dg-big-canvas">
              <SceneSvg scene={scene} id={`${id}b`} label={label} />
            </div>
          </div>
        </div>
      )}
    </figure>
  );
}
