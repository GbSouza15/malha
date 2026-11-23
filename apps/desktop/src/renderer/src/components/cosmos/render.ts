import type { CosmosKey } from "../../lib/cosmos";

// O desenho dos avatares, a partir de imagens reais (assets/cosmos/):
// - planetas, luas e estrelas: um mapa da superfície enrolado numa esfera, com luz do sol, sombra, atmosfera e rotação;
// - nebulosas, galáxias, o buraco negro e o cometa: a foto, recortada em círculo, girando e respirando devagar.
// As imagens vêm embutidas no código (data URL): lidas de um arquivo local, o canvas não deixaria ler os pixels.

export interface Renderer {
  /** Esferas: pintam pixel a pixel em `D` (RGBA, já preto). */
  draw?(D: Uint8ClampedArray, phase: number, t: number): void;
  /** Fotos: desenham direto no canvas. */
  paint?(ctx: CanvasRenderingContext2D, S: number, phase: number, t: number): void;
}
type RGB = [number, number, number];

const FILES = import.meta.glob("../../assets/cosmos/*.{jpg,png}", { query: "?inline", import: "default" }) as Record<string, () => Promise<string>>;

/**
 * Decodifica uma imagem. Sem cache: as texturas leem os pixels e soltam a imagem na hora (os bytes ficam só na
 * textura); as fotos guardam a delas dentro do próprio desenho, que vive enquanto algum avatar o usa.
 */
function image(name: string): Promise<HTMLImageElement> {
  const load = Object.entries(FILES).find(([path]) => path.endsWith(`/${name}`))?.[1];
  if (!load) return Promise.reject(new Error(`imagem do avatar não encontrada: ${name}`));
  return load().then(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    return img;
  });
}

interface Texture {
  w: number;
  h: number;
  px: Uint8ClampedArray;
}
// Texturas prontas ficam só enquanto algum desenho as usa (referência fraca): quando os avatares que as mostram
// saem da tela e o desenho é descartado (AgentAvatar), a memória volta. As em leitura ficam aqui até terminar.
const textures = new Map<string, WeakRef<Texture>>();
const reading = new Map<string, Promise<Texture>>();
/** Os pixels de uma imagem (lidos uma vez por imagem e ajuste, enquanto alguém os usar). */
function texture(name: string, fix?: (px: Uint8ClampedArray) => void): Promise<Texture> {
  const id = `${name}|${fix?.name ?? ""}`;
  const ready = textures.get(id)?.deref();
  if (ready) return Promise.resolve(ready);
  let p = reading.get(id);
  if (!p) {
    p = readTexture(name, fix).then(
      (tex) => {
        textures.set(id, new WeakRef(tex));
        reading.delete(id);
        return tex;
      },
      (err: unknown) => {
        reading.delete(id);
        throw err;
      },
    );
    reading.set(id, p);
  }
  return p;
}
async function readTexture(name: string, fix?: (px: Uint8ClampedArray) => void): Promise<Texture> {
  const img = await image(name);
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0);
  const px = ctx.getImageData(0, 0, w, h).data;
  // A imagem decodificada e o canvas auxiliar não servem mais: só os pixels seguem.
  img.removeAttribute("src");
  c.width = c.height = 0;
  fix?.(px);
  return { w, h, px };
}

const clamp = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t);

/** Leitura bilinear (sem serrilhado), com a longitude dando a volta. */
function sample(t: Texture, u: number, v: number, out: number[]) {
  u = ((u % t.w) + t.w) % t.w;
  const i0 = Math.floor(u),
    i1 = (i0 + 1) % t.w,
    fu = u - i0;
  const j0 = Math.min(t.h - 2, Math.max(0, Math.floor(v))),
    fv = clamp(v - j0);
  const a = (j0 * t.w + i0) * 4,
    b = (j0 * t.w + i1) * 4,
    c = ((j0 + 1) * t.w + i0) * 4,
    d = ((j0 + 1) * t.w + i1) * 4;
  const w00 = (1 - fu) * (1 - fv),
    w10 = fu * (1 - fv),
    w01 = (1 - fu) * fv,
    w11 = fu * fv;
  const p = t.px;
  for (let k = 0; k < 4; k++) out[k] = p[a + k]! * w00 + p[b + k]! * w10 + p[c + k]! * w01 + p[d + k]! * w11;
}

// ── Esferas ─────────────────────────────────────────────────────────────

const LIGHT = (() => {
  const v = [-0.66, 0.42, 0.62],
    m = Math.hypot(...v);
  return v.map((a) => a / m) as RGB;
})();

interface SphereOpts {
  /** Raio, em fração do lado do canvas. */
  R?: number;
  /** Inclinação do eixo, em graus. */
  tilt?: number;
  spin?: number;
  /** Cor da atmosfera (borda iluminada e brilho fora do disco). */
  atm?: RGB;
  /** Estrela: brilha sozinha (sem lado escuro), com coroa e escurecimento do limbo. */
  star?: { tint: RGB; corona: RGB; reach: number };
  /** Camada de nuvens (Terra), que gira um pouco mais rápido. */
  clouds?: Texture;
  /** O canal alfa da textura marca o mar, que reflete o sol. */
  sea?: boolean;
}

function sphere(tex: Texture, o: SphereOpts, S: number): Renderer {
  const R = (o.R ?? 0.37) * S,
    c = S / 2,
    tilt = ((o.tilt ?? 0) * Math.PI) / 180,
    ct = Math.cos(tilt),
    st = Math.sin(tilt);
  const disk: number[] = []; // índice, v (linha), u (coluna, sem rotação), luz, reflexo, borda da atmosfera, antisserrilhado
  const outer: number[] = []; // índice, intensidade
  const hx = LIGHT[0],
    hy = LIGHT[1],
    hz = LIGHT[2] + 1,
    hm = Math.hypot(hx, hy, hz);
  for (let py = 0; py < S; py++)
    for (let px = 0; px < S; px++) {
      const ux = (px + 0.5 - c) / R,
        uy = (py + 0.5 - c) / R,
        r2 = ux * ux + uy * uy;
      const k = (py * S + px) * 4;
      if (r2 <= 1) {
        const nz = Math.sqrt(1 - r2),
          nx = ux,
          ny = -uy;
        const d = clamp(nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]);
        const tx = nx * ct - ny * st,
          ty = nx * st + ny * ct;
        const la = Math.asin(Math.max(-1, Math.min(1, ty))),
          lo = Math.atan2(tx, nz);
        const v = (0.5 - la / Math.PI) * tex.h - 0.5,
          u = (lo / (2 * Math.PI) + 0.5) * tex.w;
        const lit = o.star ? 0.5 + 0.5 * Math.pow(nz, 0.5) : 0.03 + 0.97 * Math.pow(d, 0.85) * (0.75 + 0.25 * nz);
        const spec = Math.pow(clamp((nx * hx + ny * hy + nz * hz) / hm), 50) * 1.1;
        const rim = o.atm ? Math.pow(1 - nz, 2.6) * clamp(d + 0.3) : 0;
        const edge = clamp((1 - Math.sqrt(r2)) * R * 1.2);
        disk.push(k, v, u, lit, spec, rim, edge);
        if (o.star && r2 > 0.94) outer.push(k, 0.95);
      } else {
        const r = Math.sqrt(r2);
        let a = 0;
        if (o.star) a = Math.exp(-(r - 1) * o.star.reach) * 0.95;
        else if (o.atm) a = Math.pow(clamp(1 - (r - 1) / 0.1), 2.2) * 0.55 * clamp(0.55 - (ux * -LIGHT[0] + uy * LIGHT[1]) * 0.7);
        if (a > 0.003) outer.push(k, a);
      }
    }
  const DS = Float32Array.from(disk),
    OS = Float32Array.from(outer);
  const spin = o.spin ?? 1,
    s = [0, 0, 0, 0],
    cl = [0, 0, 0, 0];
  const glow = o.star?.corona ?? o.atm;
  return {
    draw(D, phase, t) {
      if (glow) {
        const flicker = o.star ? 0.9 + 0.1 * Math.sin(t * 1.7) : 1;
        for (let i = 0; i < OS.length; i += 2) {
          const k = OS[i]!,
            a = OS[i + 1]! * flicker;
          D[k] = D[k]! + glow[0] * a;
          D[k + 1] = D[k + 1]! + glow[1] * a;
          D[k + 2] = D[k + 2]! + glow[2] * a;
        }
      }
      const shift = ((phase * spin) / (2 * Math.PI)) * tex.w;
      const cshift = o.clouds ? ((phase * spin * 1.25) / (2 * Math.PI)) * o.clouds.w : 0;
      for (let i = 0; i < DS.length; i += 7) {
        const k = DS[i]!,
          v = DS[i + 1]!,
          u = DS[i + 2]!,
          lit = DS[i + 3]!,
          e = DS[i + 6]!;
        sample(tex, u + shift, v, s);
        let r = s[0]!,
          g = s[1]!,
          b = s[2]!;
        if (o.star) {
          r *= o.star.tint[0];
          g *= o.star.tint[1];
          b *= o.star.tint[2];
        }
        if (o.clouds) {
          sample(o.clouds, (u / tex.w) * o.clouds.w + cshift, (v / tex.h) * o.clouds.h, cl);
          const a = clamp((cl[0]! - 30) / 200) * 0.9;
          r += (250 - r) * a;
          g += (250 - g) * a;
          b += (252 - b) * a;
        }
        r *= lit;
        g *= lit;
        b *= lit;
        if (o.sea && s[3]! > 0) {
          const sp = DS[i + 4]! * s[3]!;
          r += sp;
          g += sp * 0.96;
          b += sp * 0.9;
        }
        const rim = DS[i + 5]!;
        if (o.atm && rim) {
          r += (o.atm[0] - r) * rim * 0.7;
          g += (o.atm[1] - g) * rim * 0.7;
          b += (o.atm[2] - b) * rim * 0.7;
        }
        D[k] = D[k]! * (1 - e) + r * e;
        D[k + 1] = D[k + 1]! * (1 - e) + g * e;
        D[k + 2] = D[k + 2]! * (1 - e) + b * e;
      }
    },
  };
}

// ── Saturno: a esfera e os anéis (da textura de anéis), com a sombra do planeta ──

function saturn(body: Texture, ring: Texture, S: number): Renderer {
  const planet = sphere(body, { R: 0.205, tilt: -12, spin: 1.4 }, S);
  const c = S / 2,
    R = 0.205 * S,
    sinT = 0.36,
    ca = Math.cos(-0.21),
    sa = Math.sin(-0.21);
  // A textura dos anéis é uma faixa: da borda de dentro (1,24 raios) até a de fora (2,33 raios)
  const IN = 1.24,
    OUT = 2.33,
    row = Math.floor(ring.h / 2),
    s = [0, 0, 0, 0];
  const back: number[] = [],
    front: number[] = [];
  for (let py = 0; py < S; py++)
    for (let px = 0; px < S; px++) {
      const x0 = (px + 0.5 - c) / R,
        y0 = (py + 0.5 - c) / R;
      const x = x0 * ca - y0 * sa,
        y = x0 * sa + y0 * ca;
      const ry = y / sinT,
        rr = Math.hypot(x, ry);
      if (rr <= IN || rr >= OUT) continue;
      sample(ring, ((rr - IN) / (OUT - IN)) * (ring.w - 1), row, s);
      const a = (s[3]! / 255) * 0.95;
      if (a < 0.01) continue;
      const k = (py * S + px) * 4;
      // O lado de trás passa atrás do planeta; o da frente, na sombra dele, escurece
      if (ry < 0) {
        if (x0 * x0 + y0 * y0 >= 1) back.push(k, a, s[0]!, s[1]!, s[2]!);
      } else {
        const shade = Math.abs(x) < 1 && x > -0.25 ? 0.2 : 0.95;
        front.push(k, a, s[0]! * shade, s[1]! * shade, s[2]! * shade);
      }
    }
  const paint = (D: Uint8ClampedArray, list: number[]) => {
    for (let i = 0; i < list.length; i += 5) {
      const k = list[i]!,
        a = list[i + 1]!;
      D[k] = D[k]! * (1 - a) + list[i + 2]! * a;
      D[k + 1] = D[k + 1]! * (1 - a) + list[i + 3]! * a;
      D[k + 2] = D[k + 2]! * (1 - a) + list[i + 4]! * a;
    }
  };
  return {
    draw(D, phase, t) {
      paint(D, back);
      planet.draw!(D, phase, t);
      paint(D, front);
    },
  };
}

// ── Fotos ───────────────────────────────────────────────────────────────

interface PhotoOpts {
  spin: number;
  zoom?: number;
  /** Em vez de girar, flutua de leve (o cometa). */
  drift?: boolean;
}
function photo(img: HTMLImageElement, o: PhotoOpts): Renderer {
  return {
    paint(ctx, S, phase, t) {
      const z = (o.zoom ?? 1.04) + 0.025 * Math.sin(t * 0.5);
      ctx.save();
      ctx.translate(S / 2, S / 2);
      if (o.drift) ctx.translate(Math.sin(phase * 0.6) * S * 0.015, Math.cos(phase * 0.45) * S * 0.01);
      else ctx.rotate(phase * o.spin);
      ctx.scale(z, z);
      ctx.imageSmoothingQuality = "high";
      // O círculo visível cabe no quadrado da foto em qualquer ângulo de rotação
      ctx.drawImage(img, -S / 2, -S / 2, S, S);
      ctx.restore();
    },
  };
}

// ── Montagem ────────────────────────────────────────────────────────────

const isBlack = (p: Uint8ClampedArray, i: number) => p[i]! + p[i + 1]! + p[i + 2]! < 36;
/** Plutão: o sul nunca foi fotografado (é preto no mapa); vira a cor média do resto. */
function fillUnknown(p: Uint8ClampedArray) {
  let r = 0,
    g = 0,
    b = 0,
    n = 0;
  for (let i = 0; i < p.length; i += 4)
    if (!isBlack(p, i)) {
      r += p[i]!;
      g += p[i + 1]!;
      b += p[i + 2]!;
      n++;
    }
  if (!n) return;
  for (let i = 0; i < p.length; i += 4)
    if (isBlack(p, i)) {
      const k = 0.9 + 0.2 * Math.random();
      p[i] = (r / n) * k;
      p[i + 1] = (g / n) * k;
      p[i + 2] = (b / n) * k;
    }
}
/** Terra: marca o mar no canal alfa (azul dominante e escuro), para o reflexo do sol. */
function markSea(p: Uint8ClampedArray) {
  for (let i = 0; i < p.length; i += 4) p[i + 3] = p[i + 2]! > p[i]! * 1.25 && p[i + 2]! >= p[i + 1]! && p[i]! < 90 ? 255 : 0;
}
const europaTint =
  (k: RGB) =>
  function europa(p: Uint8ClampedArray): void {
    for (let i = 0; i < p.length; i += 4) {
      p[i] = p[i]! * k[0];
      p[i + 1] = p[i + 1]! * k[1];
      p[i + 2] = p[i + 2]! * k[2];
    }
  };

const SPHERES: Partial<Record<CosmosKey, [string, SphereOpts, ((p: Uint8ClampedArray) => void)?]>> = {
  jupiter: ["jupiter.jpg", { spin: 1.6, tilt: 3 }],
  marte: ["mars.jpg", { atm: [255, 165, 120], tilt: 25 }],
  netuno: ["neptune.jpg", { atm: [105, 150, 255], tilt: 28 }],
  urano: ["uranus.jpg", { atm: [170, 235, 240], tilt: 82 }],
  venus: ["venus_atmosphere.jpg", { atm: [255, 220, 150], spin: 0.4 }],
  mercurio: ["mercury.jpg", {}],
  plutao: ["pluto.jpg", { tilt: -30 }, fillUnknown],
  lua: ["moon.jpg", { spin: 0.5 }],
  io: ["io.jpg", {}],
  europa: ["europa.jpg", {}, europaTint([1, 0.93, 0.82])],
  sol: ["sun.jpg", { R: 0.32, spin: 0.3, star: { tint: [1, 1, 1], corona: [255, 160, 60], reach: 6 } }],
  betelgeuse: ["sun.jpg", { R: 0.34, spin: 0.2, star: { tint: [1, 0.55, 0.38], corona: [240, 90, 35], reach: 3.6 } }],
};
const PHOTOS: Partial<Record<CosmosKey, [string, PhotoOpts]>> = {
  m87: ["m87.jpg", { spin: 0.35, zoom: 1.12 }],
  andromeda: ["andromeda.jpg", { spin: 0.06 }],
  rodamoinho: ["rodamoinho.jpg", { spin: 0.12 }],
  anel: ["anel.jpg", { spin: 0.05 }],
  helice: ["helice.jpg", { spin: 0.05 }],
  orion: ["orion.jpg", { spin: 0.03, zoom: 1.08 }],
  caranguejo: ["caranguejo.jpg", { spin: 0.05 }],
  halebopp: ["halebopp.jpg", { spin: 0, drift: true, zoom: 1.08 }],
};

/** Monta o desenho de um objeto num canvas de S×S pixels (carrega as imagens na primeira vez). */
export async function buildRenderer(key: CosmosKey, S: number): Promise<Renderer> {
  const ph = PHOTOS[key];
  if (ph) return photo(await image(ph[0]), ph[1]);
  if (key === "saturno") return saturn(await texture("saturn.jpg"), await texture("saturn_ring.png"), S);
  if (key === "terra") {
    const [day, clouds] = await Promise.all([texture("earth_daymap.jpg", markSea), texture("earth_clouds.jpg")]);
    return sphere(day, { atm: [110, 165, 255], tilt: 23, clouds, sea: true }, S);
  }
  const def = SPHERES[key]!;
  return sphere(await texture(def[0], def[2]), def[1], S);
}
