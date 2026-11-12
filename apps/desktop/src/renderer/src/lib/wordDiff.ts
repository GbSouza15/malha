// Diferença palavra a palavra entre uma linha removida e a que a substituiu: é o que destaca, dentro da linha,
// exatamente o trecho que mudou (o resto da linha fica com a cor normal de adicionada/removida).

export interface Piece {
  text: string;
  changed: boolean;
}

/** Palavras, espaços e pontuação viram pedaços separados (assim "foo(1)" → "foo(2)" destaca só o número). */
const tokens = (s: string) => s.match(/\w+|\s+|[^\w\s]/gu) ?? [];

/** Para não travar com linhas enormes: acima disso, a linha inteira conta como mudada. */
const LIMIT = 400;

export function wordDiff(before: string, after: string): { before: Piece[]; after: Piece[] } {
  const a = tokens(before);
  const b = tokens(after);
  if (a.length > LIMIT || b.length > LIMIT) return { before: [{ text: before, changed: true }], after: [{ text: after, changed: true }] };
  // Maior subsequência comum (programação dinâmica clássica)
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const outA: Piece[] = [];
  const outB: Piece[] = [];
  const push = (out: Piece[], text: string, changed: boolean) => {
    const last = out.at(-1);
    if (last && last.changed === changed) last.text += text;
    else out.push({ text, changed });
  };
  let i = 0,
    j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      push(outA, a[i]!, false);
      push(outB, b[j]!, false);
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) push(outA, a[i++]!, true);
    else push(outB, b[j++]!, true);
  }
  while (i < a.length) push(outA, a[i++]!, true);
  while (j < b.length) push(outB, b[j++]!, true);
  return { before: outA, after: outB };
}
