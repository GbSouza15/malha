// Diferença linha a linha entre duas versões de um arquivo (o algoritmo de Myers, o mesmo do git), agrupada em
// trechos com contexto. É o que o modo Código mostra e edita: cada trecho pode ser mantido, desfeito ou editado.

export type DiffOp = { kind: " " | "+" | "-"; oldNo?: number; newNo?: number; text: string };

export interface Hunk {
  /** Índice (base 0) da primeira linha do trecho no arquivo antigo e no novo. */
  oldStart: number;
  newStart: number;
  oldCount: number;
  newCount: number;
  rows: DiffOp[];
  /** Identifica o trecho pelo conteúdo (o mesmo trecho mantido continua mantido depois de outra edição). */
  key: string;
}

/** Acima disto o diff desiste de achar a menor diferença e marca o resto como trocado (arquivos enormes e muito mudados). */
const MAX_EDIT_DISTANCE = 4000;

/** As operações que levam de `a` a `b` (linhas iguais, removidas e adicionadas), na ordem. */
export function diffLines(a: readonly string[], b: readonly string[]): DiffOp[] {
  // Prefixo e sufixo iguais saem antes: o caso comum (poucas mudanças num arquivo grande) fica barato.
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const A = a.slice(pre, a.length - suf);
  const B = b.slice(pre, b.length - suf);
  const mid = myers(A, B);
  const out: DiffOp[] = [];
  let i = 0;
  let j = 0;
  for (let k = 0; k < pre; k++) out.push({ kind: " ", oldNo: i + 1, newNo: j + 1, text: a[k]! }), i++, j++;
  for (const op of mid) {
    if (op === " ") out.push({ kind: " ", oldNo: i + 1, newNo: j + 1, text: a[i]! }), i++, j++;
    else if (op === "-") out.push({ kind: "-", oldNo: i + 1, text: a[i]! }), i++;
    else out.push({ kind: "+", newNo: j + 1, text: b[j]! }), j++;
  }
  for (let k = 0; k < suf; k++) out.push({ kind: " ", oldNo: i + 1, newNo: j + 1, text: a[i]! }), i++, j++;
  return out;
}

function myers(a: readonly string[], b: readonly string[]): Array<" " | "+" | "-"> {
  const n = a.length;
  const m = b.length;
  if (!n) return Array<"+">(m).fill("+");
  if (!m) return Array<"-">(n).fill("-");
  const max = Math.min(n + m, MAX_EDIT_DISTANCE);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!) ? v[off + k + 1]! : v[off + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) x++, y++;
      v[off + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
    if (found >= 0) break;
  }
  // Diferente demais: tudo o que sobrou vira removido e adicionado.
  if (found < 0) return [...Array<"-">(n).fill("-"), ...Array<"+">(m).fill("+")];
  const ops: Array<" " | "+" | "-"> = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const pv = trace[d]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && pv[off + k - 1]! < pv[off + k + 1]!) ? k + 1 : k - 1;
    const prevX = pv[off + prevK]!;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) ops.push(" "), x--, y--;
    ops.push(x === prevX ? "+" : "-");
    x = prevX;
    y = prevY;
  }
  while (x > 0 && y > 0) ops.push(" "), x--, y--;
  return ops.reverse();
}

/** Os trechos mudados, com `context` linhas iguais em volta (trechos próximos viram um só). */
export function hunksOf(ops: readonly DiffOp[], context = 3): Hunk[] {
  const changed = ops.map((o, i) => (o.kind === " " ? -1 : i)).filter((i) => i >= 0);
  if (!changed.length) return [];
  const ranges: Array<[number, number]> = [];
  for (const i of changed) {
    const s = Math.max(0, i - context);
    const e = Math.min(ops.length - 1, i + context);
    const last = ranges.at(-1);
    if (last && s <= last[1] + 1) last[1] = Math.max(last[1], e);
    else ranges.push([s, e]);
  }
  // Onde cada operação está, nos dois arquivos (base 0).
  const posOld: number[] = [];
  const posNew: number[] = [];
  let i = 0;
  let j = 0;
  for (const o of ops) {
    posOld.push(i);
    posNew.push(j);
    if (o.kind !== "+") i++;
    if (o.kind !== "-") j++;
  }
  return ranges.map(([s, e]) => {
    const rows = ops.slice(s, e + 1);
    const oldCount = rows.filter((r) => r.kind !== "+").length;
    const newCount = rows.filter((r) => r.kind !== "-").length;
    return { oldStart: posOld[s]!, newStart: posNew[s]!, oldCount, newCount, rows, key: hunkKey(rows) };
  });
}

function hunkKey(rows: readonly DiffOp[]): string {
  let h = 2166136261;
  for (const r of rows) {
    if (r.kind === " ") continue;
    const s = r.kind + r.text;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    h = Math.imul(h ^ 10, 16777619);
  }
  return (h >>> 0).toString(36);
}

/** As linhas do arquivo antigo que um trecho cobre (para desfazer: volta exatamente ao que era). */
export const oldLinesOf = (h: Hunk) => h.rows.filter((r) => r.kind !== "+").map((r) => r.text);

/** Troca as linhas [start, start+count) de `lines` por `repl`. */
export const replaceRange = (lines: readonly string[], start: number, count: number, repl: readonly string[]) => [...lines.slice(0, start), ...repl, ...lines.slice(start + count)];

/** Linhas de um texto (e como juntá-las de volta do mesmo jeito: \r\n ou \n). */
export function splitText(text: string): { lines: string[]; eol: "\r\n" | "\n" } {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  return { lines: text.split(/\r?\n/), eol };
}
