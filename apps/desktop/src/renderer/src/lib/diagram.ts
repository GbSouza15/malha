// Diagramas Mermaid desenhados na resposta, sem biblioteca: lê o subconjunto que os agentes usam (fluxograma e
// sequência) e devolve uma cena simples (caixas, linhas e textos) que a tela desenha em SVG com elementos do React.
// Nada do texto vira HTML. O que não der para ler (outro tipo de diagrama, sintaxe estranha, grande demais) volta
// `null` e a tela mostra o código.

export type ShapeKind = "rect" | "round" | "stadium" | "diamond" | "circle" | "participant";

export interface SceneShape {
  x: number;
  y: number;
  w: number;
  h: number;
  kind: ShapeKind;
  lines: string[];
}

export interface SceneLine {
  /** Caminho SVG (M/L/C). */
  d: string;
  dashed: boolean;
  thick: boolean;
  /** Ponta de seta no fim (a linha "---" não tem). */
  arrow: boolean;
  /** Linha de vida do diagrama de sequência: fininha e sem destaque. */
  guide?: boolean;
}

export interface SceneLabel {
  x: number;
  y: number;
  text: string;
  anchor: "start" | "middle";
  /** Fundo atrás do texto (rótulo em cima de uma linha). */
  bg: boolean;
  muted?: boolean;
}

export interface Scene {
  kind: "flowchart" | "sequence";
  width: number;
  height: number;
  shapes: SceneShape[];
  lines: SceneLine[];
  labels: SceneLabel[];
}

const MAX_NODES = 60;
const MAX_MESSAGES = 120;
const CHAR_W = 6.9;
const LINE_H = 16;
const WRAP = 24;

/** Quebra o texto em linhas de até `max` letras (sem cortar palavra, a não ser que ela sozinha passe do limite). */
export function wrapText(text: string, max = WRAP): string[] {
  const words = text.replace(/<br\s*\/?>/gi, "\n").split(/\n/).flatMap((l, i) => (i ? ["\n", ...l.split(/\s+/)] : l.split(/\s+/)));
  const out: string[] = [];
  let cur = "";
  for (const w of words) {
    if (w === "\n") {
      out.push(cur);
      cur = "";
      continue;
    }
    if (!w) continue;
    if (!cur) cur = w;
    else if ((cur + " " + w).length <= max) cur += " " + w;
    else {
      out.push(cur);
      cur = w;
    }
  }
  if (cur || !out.length) out.push(cur);
  return out.map((l) => (l.length > max * 2 ? `${l.slice(0, max * 2 - 1)}…` : l));
}

const textW = (lines: string[]) => Math.max(...lines.map((l) => l.length)) * CHAR_W;

/** Tira aspas e entidades simples que o Mermaid aceita nos rótulos. */
const clean = (s: string) =>
  s
    .trim()
    .replace(/^"(.*)"$/s, "$1")
    .replace(/#quot;/g, '"')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();

/** As linhas úteis: sem comentários (%%), sem diretivas e sem linhas vazias; ";" também separa. */
function bodyLines(src: string): string[] {
  return src
    .replace(/\r\n/g, "\n")
    .replace(/%%\{[\s\S]*?\}%%/g, "")
    .split("\n")
    .map((l) => l.replace(/%%.*$/, "").trim())
    .filter(Boolean);
}

/** Lê e monta a cena; `null` quando não é um tipo suportado ou não deu para ler. */
export function parseDiagram(src: string): Scene | null {
  const lines = bodyLines(src);
  const head = lines[0] ?? "";
  try {
    if (/^(flowchart|graph)\b/i.test(head)) return flowchart(lines);
    if (/^sequenceDiagram\b/.test(head)) return sequence(lines);
  } catch {
    return null;
  }
  return null;
}

// ── Fluxograma ──────────────────────────────────────────────────────────

interface FNode {
  id: string;
  label: string;
  kind: ShapeKind;
}
interface FEdge {
  from: string;
  to: string;
  label: string;
  dashed: boolean;
  thick: boolean;
  arrow: boolean;
}

// Formas, da mais longa para a mais curta (para "((" ganhar de "(").
const SHAPES: Array<[RegExp, ShapeKind]> = [
  [/^\(\((.*?)\)\)/, "circle"],
  [/^\(\[(.*?)\]\)/, "stadium"],
  [/^\[\[(.*?)\]\]/, "rect"],
  [/^\[\((.*?)\)\]/, "round"],
  [/^\[\/(.*?)[\\/]\]/, "rect"],
  [/^\[\\(.*?)[\\/]\]/, "rect"],
  [/^\{\{(.*?)\}\}/, "diamond"],
  [/^\[(.*?)\]/, "rect"],
  [/^\((.*?)\)/, "round"],
  [/^\{(.*?)\}/, "diamond"],
  [/^>(.*?)\]/, "rect"],
];

const ID = /^([A-Za-z0-9_]\w*)/;
// Ligação: "-->", "---", "-.->", "==>", com rótulo "|texto|" depois ou "-- texto -->" no meio.
const LINK = /^\s*(?:(--|==|-\.)\s+([^|>]*?)\s+)?(-{2,}>|-{3,}|={2,}>|={3,}|-\.+->|-\.+-|--[ox]|==[ox])\s*(?:\|([^|]*)\|)?\s*/;

/** ";" separa comandos, mas não dentro de rótulo ("&amp;", "[a; b]"). */
function splitStatements(line: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = false;
  let cur = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === '"') quote = !quote;
    else if (!quote && "[({".includes(c)) depth++;
    else if (!quote && "])}".includes(c)) depth = Math.max(0, depth - 1);
    else if (c === ";" && !quote && depth === 0 && !/&#?\w+$/.test(cur)) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  out.push(cur);
  return out.map((p) => p.trim()).filter(Boolean);
}

function readNode(s: string, nodes: Map<string, FNode>): { id: string; rest: string } | null {
  const m = ID.exec(s);
  if (!m) return null;
  const id = m[1]!;
  let rest = s.slice(id.length);
  for (const [re, kind] of SHAPES) {
    const sm = re.exec(rest);
    if (sm) {
      nodes.set(id, { id, label: clean(sm[1]!), kind });
      rest = rest.slice(sm[0].length);
      break;
    }
  }
  if (!nodes.has(id)) nodes.set(id, { id, label: id, kind: "rect" });
  // ":::classe" não muda nada aqui.
  rest = rest.replace(/^:::[\w-]+/, "");
  return { id, rest };
}

function flowchart(src: string[]): Scene | null {
  const dir = /^(?:flowchart|graph)\s+(TD|TB|LR|RL|BT)/i.exec(src[0]!)?.[1]?.toUpperCase() ?? "TD";
  const horizontal = dir === "LR" || dir === "RL";
  const nodes = new Map<string, FNode>();
  const edges: FEdge[] = [];
  for (const raw of src.slice(1).flatMap(splitStatements)) {
    if (/^(subgraph|end|style|classDef|class|click|linkStyle|direction)\b/.test(raw)) continue;
    let s = raw;
    let prev = readNode(s, nodes);
    if (!prev) return null;
    s = prev.rest;
    // "A & B --> C" não é suportado: lê só o primeiro de cada lado.
    while (s.trim()) {
      const lm = LINK.exec(s);
      if (!lm) break;
      const op = lm[3]!;
      const label = clean(lm[4] ?? lm[2] ?? "");
      s = s.slice(lm[0].length);
      const next = readNode(s, nodes);
      if (!next) return null;
      edges.push({ from: prev.id, to: next.id, label, dashed: op.includes("."), thick: op.startsWith("="), arrow: /[>ox]$/.test(op) });
      prev = next;
      s = next.rest;
    }
  }
  if (!nodes.size || nodes.size > MAX_NODES) return null;

  // Camadas: caminho mais longo a partir das origens, ignorando as ligações que voltam (laços).
  const ids = [...nodes.keys()];
  const out = new Map(ids.map((id) => [id, [] as string[]]));
  const back = new Set<FEdge>();
  const state = new Map<string, 1 | 2>();
  const visit = (id: string) => {
    state.set(id, 1);
    for (const e of edges.filter((x) => x.from === id)) {
      const st = state.get(e.to);
      if (st === 1) back.add(e);
      else if (!st) visit(e.to);
    }
    state.set(id, 2);
  };
  for (const id of ids) if (!state.has(id)) visit(id);
  for (const e of edges) if (!back.has(e) && e.from !== e.to) out.get(e.from)!.push(e.to);
  const layer = new Map<string, number>();
  const depth = (id: string, seen: Set<string>): number => {
    if (layer.has(id)) return layer.get(id)!;
    seen.add(id);
    const preds = edges.filter((e) => e.to === id && !back.has(e) && e.from !== id && !seen.has(e.from));
    const d = preds.length ? Math.max(...preds.map((e) => depth(e.from, seen) + 1)) : 0;
    layer.set(id, d);
    return d;
  };
  for (const id of ids) depth(id, new Set());
  const layers: string[][] = [];
  for (const id of ids) (layers[layer.get(id)!] ??= []).push(id);
  // Ordem dentro da camada: média da posição de quem aponta para ele (duas passadas bastam para poucos nós).
  for (let pass = 0; pass < 2; pass++) {
    for (let l = 1; l < layers.length; l++) {
      const pos = new Map(layers[l - 1]!.map((id, i) => [id, i]));
      const bary = (id: string) => {
        const ps = edges.filter((e) => e.to === id && pos.has(e.from)).map((e) => pos.get(e.from)!);
        return ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : Number.MAX_SAFE_INTEGER;
      };
      layers[l]!.sort((a, b) => bary(a) - bary(b));
    }
  }

  const size = new Map<string, { w: number; h: number; lines: string[] }>();
  for (const n of nodes.values()) {
    const ls = wrapText(n.label);
    let w = Math.max(textW(ls) + 28, 72);
    let h = ls.length * LINE_H + 18;
    if (n.kind === "diamond") {
      w = w * 1.35;
      h = h * 1.5;
    }
    if (n.kind === "circle") w = h = Math.max(w, h);
    size.set(n.id, { w, h, lines: ls });
  }
  const GAP_MAIN = horizontal ? 70 : 56;
  // Setas com rótulo pedem mais espaço entre as caixas (os rótulos de setas irmãs ficam lado a lado).
  const GAP_CROSS = (horizontal ? 26 : 34) + (edges.some((e) => e.label) ? 24 : 0);
  const PAD = 16;
  // Tamanho de cada camada no eixo principal (a maior caixa) e no cruzado (a soma).
  const mainOf = (id: string) => (horizontal ? size.get(id)!.w : size.get(id)!.h);
  const crossOf = (id: string) => (horizontal ? size.get(id)!.h : size.get(id)!.w);
  const layerMain = layers.map((ls) => Math.max(...ls.map(mainOf)));
  const layerCross = layers.map((ls) => ls.reduce((s, id) => s + crossOf(id), 0) + GAP_CROSS * (ls.length - 1));
  const totalCross = Math.max(...layerCross);
  const pos = new Map<string, { cx: number; cy: number }>();
  let mainAt = PAD;
  layers.forEach((ls, l) => {
    let crossAt = PAD + (totalCross - layerCross[l]!) / 2;
    for (const id of ls) {
      const c = crossAt + crossOf(id) / 2;
      const m = mainAt + layerMain[l]! / 2;
      pos.set(id, horizontal ? { cx: m, cy: c } : { cx: c, cy: m });
      crossAt += crossOf(id) + GAP_CROSS;
    }
    mainAt += layerMain[l]! + GAP_MAIN;
  });
  const mainTotal = mainAt - GAP_MAIN + PAD;
  const crossTotal = totalCross + PAD * 2;
  let width = horizontal ? mainTotal : crossTotal;
  let height = horizontal ? crossTotal : mainTotal;
  // RL e BT: espelha.
  if (dir === "RL" || dir === "BT") {
    for (const [id, p] of pos) pos.set(id, dir === "RL" ? { cx: width - p.cx, cy: p.cy } : { cx: p.cx, cy: height - p.cy });
  }

  const shapes: SceneShape[] = [...nodes.values()].map((n) => {
    const p = pos.get(n.id)!;
    const s = size.get(n.id)!;
    return { x: p.cx - s.w / 2, y: p.cy - s.h / 2, w: s.w, h: s.h, kind: n.kind, lines: s.lines };
  });
  // Onde a linha encosta na borda da caixa, na direção do outro ponto.
  const border = (id: string, tx: number, ty: number) => {
    const p = pos.get(id)!;
    const s = size.get(id)!;
    const dx = tx - p.cx;
    const dy = ty - p.cy;
    if (!dx && !dy) return { x: p.cx, y: p.cy };
    const sx = s.w / 2 / Math.abs(dx || 1e-9);
    const sy = s.h / 2 / Math.abs(dy || 1e-9);
    const k = Math.min(sx, sy);
    return { x: p.cx + dx * k, y: p.cy + dy * k };
  };
  const lines: SceneLine[] = [];
  const labels: SceneLabel[] = [];
  const r = (v: number) => Math.round(v * 10) / 10;
  // Onde já há rótulo: um rótulo novo que colidiria procura outro ponto da mesma seta.
  const taken: { x0: number; y0: number; x1: number; y1: number }[] = [];
  const boxOf = (x: number, y: number, ls: string[]) => {
    const w = textW(ls) + 10;
    return { x0: x - w / 2, y0: y - 8, x1: x + w / 2, y1: y - 8 + ls.length * 14 + 4 };
  };
  const hits = (b: { x0: number; y0: number; x1: number; y1: number }) => taken.some((o) => b.x0 < o.x1 && b.x1 > o.x0 && b.y0 < o.y1 && b.y1 > o.y0);
  for (const e of edges) {
    const a = pos.get(e.from)!;
    const b = pos.get(e.to)!;
    let d: string;
    let lx: number;
    let ly: number;
    let along: ((t: number) => { x: number; y: number }) | null = null;
    if (e.from === e.to) {
      const s = size.get(e.from)!;
      const x0 = a.cx + s.w / 2;
      d = `M${r(x0)} ${r(a.cy - 6)} C${r(x0 + 36)} ${r(a.cy - 30)} ${r(x0 + 36)} ${r(a.cy + 30)} ${r(x0)} ${r(a.cy + 6)}`;
      lx = x0 + 34;
      ly = a.cy;
      width = Math.max(width, x0 + 60);
    } else if (back.has(e)) {
      // Volta: uma curva por fora, para não cortar as caixas do meio.
      const p1 = border(e.from, b.cx, b.cy);
      const p2 = border(e.to, a.cx, a.cy);
      const bend = 40;
      const c1 = horizontal ? { x: p1.x, y: Math.max(p1.y, p2.y) + bend } : { x: Math.max(p1.x, p2.x) + bend, y: p1.y };
      const c2 = horizontal ? { x: p2.x, y: Math.max(p1.y, p2.y) + bend } : { x: Math.max(p1.x, p2.x) + bend, y: p2.y };
      d = `M${r(p1.x)} ${r(p1.y)} C${r(c1.x)} ${r(c1.y)} ${r(c2.x)} ${r(c2.y)} ${r(p2.x)} ${r(p2.y)}`;
      lx = (c1.x + c2.x) / 2;
      ly = (c1.y + c2.y) / 2;
      width = Math.max(width, c1.x + 20);
      height = Math.max(height, c1.y + 20);
    } else {
      const p1 = border(e.from, b.cx, b.cy);
      const p2 = border(e.to, a.cx, a.cy);
      d = `M${r(p1.x)} ${r(p1.y)} L${r(p2.x)} ${r(p2.y)}`;
      lx = (p1.x + p2.x) / 2;
      ly = (p1.y + p2.y) / 2;
      along = (t) => ({ x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t });
    }
    lines.push({ d, dashed: e.dashed, thick: e.thick, arrow: e.arrow });
    if (e.label) {
      const ls = wrapText(e.label, 28);
      let at = { x: lx, y: ly };
      if (hits(boxOf(at.x, at.y + 4, ls)) && along) {
        const free = [0.7, 0.3, 0.85, 0.15].map(along).find((p) => !hits(boxOf(p.x, p.y + 4, ls)));
        if (free) at = free;
      }
      taken.push(boxOf(at.x, at.y + 4, ls));
      for (const [i, t] of ls.entries()) labels.push({ x: at.x, y: at.y + 4 + i * 14, text: t, anchor: "middle", bg: true });
    }
  }
  return { kind: "flowchart", width: Math.ceil(width), height: Math.ceil(height), shapes, lines, labels };
}

// ── Sequência ───────────────────────────────────────────────────────────

interface Actor {
  id: string;
  label: string;
}

// "A->>B: texto", com as setas do Mermaid (cheia, pontilhada, sem ponta, x, assíncrona) e o +/- de ativar.
const MSG = /^([^\s:+-][^:]*?)\s*(-->>|->>|-->|->|--x|-x|--\)|-\))\s*[+-]?\s*([^:]+?)\s*:\s*(.*)$/;
const NOTE = /^note\s+(left of|right of|over)\s+([^:]+?)\s*:\s*(.*)$/i;
const BLOCK = /^(loop|alt|else|opt|par|and|critical|break|rect)\b\s*(.*)$/;

function sequence(lines: string[]): Scene | null {
  const actors: Actor[] = [];
  const actorOf = (raw: string): Actor => {
    const id = clean(raw);
    let a = actors.find((x) => x.id === id);
    if (!a) actors.push((a = { id, label: id }));
    return a;
  };
  type Item =
    | { t: "msg"; from: Actor; to: Actor; text: string; dashed: boolean; arrow: boolean }
    | { t: "note"; over: Actor[]; side: "left" | "right" | "over"; text: string }
    | { t: "block"; text: string };
  const items: Item[] = [];
  for (const l of lines.slice(1)) {
    const p = /^(participant|actor)\s+(.+?)(?:\s+as\s+(.+))?$/.exec(l);
    if (p) {
      const a = actorOf(p[2]!);
      if (p[3]) a.label = clean(p[3]);
      continue;
    }
    if (/^(autonumber|activate|deactivate|end|title|box)\b/.test(l)) continue;
    const n = NOTE.exec(l);
    if (n) {
      const side = n[1]!.toLowerCase().startsWith("left") ? "left" : n[1]!.toLowerCase().startsWith("right") ? "right" : "over";
      items.push({ t: "note", side, over: n[2]!.split(",").map((s) => actorOf(s)), text: clean(n[3]!) });
      continue;
    }
    const b = BLOCK.exec(l);
    if (b) {
      if (b[1] !== "rect") items.push({ t: "block", text: `${b[1]}${b[2] ? ` · ${clean(b[2])}` : ""}` });
      continue;
    }
    const m = MSG.exec(l);
    if (!m) continue;
    const op = m[2]!;
    items.push({ t: "msg", from: actorOf(m[1]!), to: actorOf(m[3]!), text: clean(m[4]!), dashed: op.startsWith("--"), arrow: op !== "->" && op !== "-->" });
  }
  if (!actors.length || items.length > MAX_MESSAGES) return null;

  const boxW = actors.map((a) => Math.max(textW(wrapText(a.label, 18)) + 28, 90));
  // Distância entre as linhas de vida: o bastante para a maior mensagem entre vizinhos.
  const gap = actors.map(() => 150);
  for (const it of items) {
    if (it.t !== "msg") continue;
    const i = actors.indexOf(it.from);
    const j = actors.indexOf(it.to);
    if (i === j) continue;
    const lo = Math.min(i, j);
    const span = Math.abs(i - j);
    const need = (Math.min(it.text.length, 60) * CHAR_W + 30) / span;
    for (let k = lo; k < lo + span; k++) gap[k] = Math.max(gap[k]!, need);
  }
  const PAD = 16;
  const xs: number[] = [];
  let x = PAD + boxW[0]! / 2;
  actors.forEach((_, i) => {
    xs.push(x);
    if (i < actors.length - 1) x += Math.max(gap[i]!, (boxW[i]! + boxW[i + 1]!) / 2 + 24);
  });
  const shapes: SceneShape[] = [];
  const lines2: SceneLine[] = [];
  const labels: SceneLabel[] = [];
  const top = PAD;
  const boxH = 32;
  actors.forEach((a, i) => shapes.push({ x: xs[i]! - boxW[i]! / 2, y: top, w: boxW[i]!, h: boxH, kind: "participant", lines: wrapText(a.label, 18).slice(0, 2) }));
  let y = top + boxH + 34;
  let right = xs[xs.length - 1]! + boxW[boxW.length - 1]! / 2 + PAD;
  for (const it of items) {
    if (it.t === "block") {
      labels.push({ x: PAD, y, text: it.text, anchor: "start", bg: false, muted: true });
      y += 24;
      continue;
    }
    if (it.t === "note") {
      const idx = it.over.map((a) => actors.indexOf(a));
      const ls = wrapText(it.text, 34);
      const w = Math.max(textW(ls) + 20, 80);
      const h = ls.length * LINE_H + 12;
      const cx = it.side === "over" ? (xs[Math.min(...idx)]! + xs[Math.max(...idx)]!) / 2 : it.side === "left" ? xs[idx[0]!]! - w / 2 - 12 : xs[idx[0]!]! + w / 2 + 12;
      shapes.push({ x: cx - w / 2, y: y - 12, w, h, kind: "rect", lines: ls });
      right = Math.max(right, cx + w / 2 + PAD);
      y += h + 14;
      continue;
    }
    const i = actors.indexOf(it.from);
    const j = actors.indexOf(it.to);
    const ls = wrapText(it.text, 60);
    y += (ls.length - 1) * 14;
    if (i === j) {
      const x0 = xs[i]!;
      lines2.push({ d: `M${x0} ${y} C${x0 + 44} ${y} ${x0 + 44} ${y + 22} ${x0 + 2} ${y + 22}`, dashed: it.dashed, thick: false, arrow: it.arrow });
      ls.forEach((t, k) => labels.push({ x: x0 + 50, y: y + 4 + k * 14 - (ls.length - 1) * 14, text: t, anchor: "start", bg: false }));
      right = Math.max(right, x0 + 50 + textW(ls) + PAD);
      y += 44;
      continue;
    }
    const d = j > i ? 1 : -1;
    lines2.push({ d: `M${xs[i]! + 3 * d} ${y} L${xs[j]! - 3 * d} ${y}`, dashed: it.dashed, thick: false, arrow: it.arrow });
    ls.forEach((t, k) => labels.push({ x: (xs[i]! + xs[j]!) / 2, y: y - 8 - (ls.length - 1 - k) * 14, text: t, anchor: "middle", bg: false }));
    y += 36;
  }
  const bottom = y;
  actors.forEach((_, i) => lines2.unshift({ d: `M${xs[i]} ${top + boxH} L${xs[i]} ${bottom}`, dashed: true, thick: false, arrow: false, guide: true }));
  return { kind: "sequence", width: Math.ceil(right), height: Math.ceil(bottom + PAD), shapes, lines: lines2, labels };
}
