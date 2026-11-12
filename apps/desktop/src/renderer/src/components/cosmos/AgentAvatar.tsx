import { useEffect, useRef } from "react";
import { COSMOS, cosmosOf, type CosmosKey } from "../../lib/cosmos";
import { buildRenderer, type Renderer } from "./render";

// O avatar de um agente: um objeto do universo, animado. Todos os avatares da tela dividem um único laço de quadros,
// que só desenha quem está visível e desacelera quem está parado. Montar um objeto pela primeira vez é caro (as
// texturas), então isso entra numa fila e acontece um por vez, sem travar a tela; até lá aparece um disco na cor dele.

interface Live {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  img: ImageData;
  renderer: Renderer | null;
  visible: boolean;
  working: boolean;
  /** Pequenos demais para animar parados: desenha um quadro e espera. */
  still: boolean;
  phase: number;
  last: number;
  drawn: boolean;
}

const live = new Set<Live>();
const reduceMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
let raf = 0;
let clock = 0;

function paint(a: Live, t: number) {
  const r = a.renderer!;
  if (r.paint) {
    const S = a.canvas.width;
    a.ctx.fillStyle = "#000";
    a.ctx.fillRect(0, 0, S, S);
    r.paint(a.ctx, S, a.phase, t);
  } else if (r.draw) {
    const D = a.img.data;
    D.fill(0);
    for (let k = 3; k < D.length; k += 4) D[k] = 255;
    r.draw(D, a.phase, t);
    a.ctx.putImageData(a.img, 0, 0);
  }
  a.drawn = true;
}

function frame(now: number) {
  raf = 0;
  const dt = clock ? Math.min(0.1, (now - clock) / 1000) : 0;
  clock = now;
  if (!document.hidden) {
    for (const a of live) {
      if (!a.renderer || !a.visible) continue;
      const animate = !reduceMotion && (a.working || !a.still);
      a.phase += dt * (a.working ? 1.3 : 0.16);
      if (!animate) {
        if (!a.drawn) paint(a, now / 1000);
        continue;
      }
      // Parado: 15 quadros por segundo bastam para girar devagar; trabalhando, 30.
      if (now - a.last < (a.working ? 33 : 66)) continue;
      a.last = now;
      paint(a, now / 1000);
    }
  }
  if (live.size) raf = requestAnimationFrame(frame);
  else clock = 0;
}
const wake = () => {
  if (!raf) raf = requestAnimationFrame(frame);
};

// Fila de montagem: um objeto por vez, entre um quadro e outro.
const built = new Map<string, Renderer>();
const queue: Array<{ key: CosmosKey; size: number; done: (r: Renderer) => void }> = [];
let pumping = false;
function pump() {
  if (pumping) return;
  pumping = true;
  const step = () => {
    const job = queue.shift();
    if (!job) {
      pumping = false;
      return;
    }
    const id = `${job.key}@${job.size}`;
    const ready = built.get(id);
    if (ready) {
      job.done(ready);
      setTimeout(step, 0);
      return;
    }
    buildRenderer(job.key, job.size)
      .then((r) => {
        built.set(id, r);
        job.done(r);
      })
      .catch((err: unknown) => console.error("[malha] avatar", job.key, err))
      .finally(() => setTimeout(step, 0));
  };
  setTimeout(step, 0);
}
function rendererFor(key: CosmosKey, size: number, done: (r: Renderer) => void) {
  const ready = built.get(`${key}@${size}`);
  if (ready) return done(ready);
  queue.push({ key, size, done });
  pump();
}

const observer =
  typeof IntersectionObserver === "function"
    ? new IntersectionObserver((entries) => {
        for (const e of entries) for (const a of live) if (a.canvas === e.target) a.visible = e.isIntersecting;
        wake();
      })
    : null;

/** O avatar do agente. `icon` é o objeto (ícones antigos caem sempre no mesmo); `working` acelera a animação. */
export function AgentAvatar({ icon, size = 36, working = false, still, title }: { icon: string; size?: number; working?: boolean; /** Sem animar quando parado (listas grandes). */ still?: boolean; title?: string }) {
  const key = cosmosOf(icon);
  const ref = useRef<HTMLCanvasElement>(null);
  const state = useRef<Live | null>(null);
  // Desenha no dobro dos pixels reais e deixa o navegador reduzir: é o que tira o serrilhado. Acima de 320 não muda nada.
  const px = Math.max(32, Math.min(320, Math.round(size * (typeof devicePixelRatio === "number" ? devicePixelRatio : 1) * 2)));

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const a: Live = { canvas, ctx, img: ctx.createImageData(px, px), renderer: null, visible: !observer, working, still: still ?? size < 28, phase: Math.random() * 6, last: 0, drawn: false };
    state.current = a;
    live.add(a);
    observer?.observe(canvas);
    let alive = true;
    rendererFor(key, px, (r) => {
      if (!alive) return;
      a.renderer = r;
      wake();
    });
    return () => {
      alive = false;
      observer?.unobserve(canvas);
      live.delete(a);
      state.current = null;
    };
    // `working` muda sem remontar (efeito abaixo).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, px, size, still]);

  useEffect(() => {
    if (state.current) {
      state.current.working = working;
      wake();
    }
  }, [working]);

  const info = COSMOS[key];
  return (
    <canvas
      ref={ref}
      className={`agent-avatar${working ? " is-working" : ""}`}
      width={px}
      height={px}
      style={{ width: size, height: size, background: `radial-gradient(circle at 40% 38%, ${info.color} 0 30%, #000 32%)` }}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      title={title}
    />
  );
}
