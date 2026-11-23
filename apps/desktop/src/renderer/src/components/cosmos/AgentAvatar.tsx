import { useEffect, useRef } from "react";
import { COSMOS, cosmosOf, type CosmosKey } from "../../lib/cosmos";
import { buildRenderer, type Renderer } from "./render";

// O avatar de um agente: um objeto do universo, animado. Todos os avatares da tela dividem um único laço de quadros,
// que só desenha quem está visível e desacelera quem está parado. O laço só roda enquanto há algo para animar (ou
// um primeiro quadro para desenhar) e pausa com a janela escondida: avatares parados desenham uma vez e pronto. Montar um objeto pela primeira vez é caro (as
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

const animates = (a: Live) => !reduceMotion && (a.working || !a.still);
/** Precisa de quadros: visível, pronto, e animando (ou ainda sem o primeiro desenho). */
const needsFrames = (a: Live) => !!a.renderer && a.visible && (!a.drawn || animates(a));
const pending = () => {
  for (const a of live) if (needsFrames(a)) return true;
  return false;
};

function frame(now: number) {
  raf = 0;
  const dt = clock ? Math.min(0.1, (now - clock) / 1000) : 0;
  clock = now;
  if (document.hidden) {
    clock = 0;
    return; // volta no visibilitychange
  }
  for (const a of live) {
    if (!a.renderer || !a.visible) continue;
    a.phase += dt * (a.working ? 1.3 : 0.16);
    if (!animates(a)) {
      if (!a.drawn) paint(a, now / 1000);
      continue;
    }
    // Parado: 15 quadros por segundo bastam para girar devagar; trabalhando, 30.
    if (now - a.last < (a.working ? 33 : 66)) continue;
    a.last = now;
    paint(a, now / 1000);
  }
  if (pending()) raf = requestAnimationFrame(frame);
  else clock = 0;
}
function wake() {
  if (!raf && !document.hidden && pending()) raf = requestAnimationFrame(frame);
}
if (typeof document !== "undefined") document.addEventListener("visibilitychange", wake);

// Desenhos prontos, por objeto e tamanho, com quantos avatares montados usam cada um. Os que ninguém usa ficam
// guardados só os últimos poucos (voltar a uma tela é rápido); os outros saem, e com eles as texturas (render.ts).
const built = new Map<string, { r: Renderer; users: number }>();
const unused = new Map<string, true>(); // ordem de inserção = do mais antigo ao mais recente
const KEEP_UNUSED = 4;
function store(id: string, r: Renderer) {
  if (built.has(id)) return;
  built.set(id, { r, users: 0 });
  unused.set(id, true);
  trim();
}
function trim() {
  while (unused.size > KEEP_UNUSED) {
    const oldest = unused.keys().next().value!;
    unused.delete(oldest);
    built.delete(oldest);
  }
}
function acquire(id: string): Renderer | undefined {
  const b = built.get(id);
  if (!b) return undefined;
  b.users++;
  unused.delete(id);
  return b.r;
}
function release(id: string) {
  const b = built.get(id);
  if (!b || --b.users > 0) return;
  unused.set(id, true);
  trim();
}

// Fila de montagem: um objeto por vez, entre um quadro e outro.
const queue: Array<{ key: CosmosKey; size: number; wanted: () => boolean; done: () => void }> = [];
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
    // Já pronto, ou o avatar saiu da tela antes da vez dele: nada a montar.
    if (built.has(id) || !job.wanted()) {
      if (job.wanted()) job.done();
      setTimeout(step, 0);
      return;
    }
    buildRenderer(job.key, job.size)
      .then((r) => {
        store(id, r);
        if (job.wanted()) job.done();
      })
      .catch((err: unknown) => console.error("[malha] avatar", job.key, err))
      .finally(() => setTimeout(step, 0));
  };
  setTimeout(step, 0);
}
/** Chama `done` quando o desenho estiver pronto (na hora, se já estiver), enquanto `wanted()` valer. */
function rendererFor(key: CosmosKey, size: number, wanted: () => boolean, done: () => void) {
  if (built.has(`${key}@${size}`)) return done();
  queue.push({ key, size, wanted, done });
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
    const id = `${key}@${px}`;
    let alive = true;
    rendererFor(
      key,
      px,
      () => alive,
      () => {
        if (!alive || a.renderer) return;
        a.renderer = acquire(id) ?? null;
        wake();
      },
    );
    return () => {
      alive = false;
      observer?.unobserve(canvas);
      live.delete(a);
      if (a.renderer) release(id);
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
