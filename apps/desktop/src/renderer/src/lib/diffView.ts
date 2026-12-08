import type { NumberedLine } from "./diffComments";

// Como o diff aparece na tela: sem as linhas técnicas do git (index, ---, +++), com "N linhas sem mudança" entre um
// trecho e outro, e trechos longos sem mudança recolhidos (abrem com um clique).

export type DiffRow =
  | { kind: "line"; index: number; line: NumberedLine }
  /** Linhas do arquivo que o diff nem traz (entre dois trechos). */
  | { kind: "gap"; count: number }
  /** Linhas sem mudança que o diff traz, mas recolhidas. */
  | { kind: "fold"; id: number; rows: Array<{ index: number; line: NumberedLine }> };

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
/** Linhas sem mudança mostradas antes e depois de cada mudança; o resto de um trecho longo fica recolhido. */
const KEEP = 3;
/** Recolhe só quando esconderia pelo menos isto (recolher 2 linhas não ajuda ninguém). */
const MIN_FOLD = 4;

export function diffRows(lines: readonly NumberedLine[]): DiffRow[] {
  const hasHunk = lines.some((l) => l.kind === "hunk");
  const out: DiffRow[] = [];
  let nextOld = 1;
  let run: Array<{ index: number; line: NumberedLine }> = [];
  let folds = 0;

  const flush = (atEnd: boolean) => {
    // O começo e o fim do trecho só precisam de contexto do lado que tem mudança.
    const before = out.length === 0 || out.at(-1)!.kind === "gap" ? 0 : KEEP;
    const after = atEnd ? 0 : KEEP;
    const hide = run.length - before - after;
    if (hide >= MIN_FOLD) {
      for (const r of run.slice(0, before)) out.push({ kind: "line", ...r });
      out.push({ kind: "fold", id: folds++, rows: run.slice(before, run.length - after) });
      for (const r of run.slice(run.length - after)) out.push({ kind: "line", ...r });
    } else for (const r of run) out.push({ kind: "line", ...r });
    run = [];
  };

  lines.forEach((line, index) => {
    if (line.kind === "hunk") {
      flush(true);
      const m = HUNK.exec(line.text);
      if (m) {
        const start = Number(m[1]);
        const gap = start - nextOld;
        if (gap > 0) out.push({ kind: "gap", count: gap });
        nextOld = start + (m[2] === undefined ? 1 : Number(m[2]));
      }
      return;
    }
    // As linhas técnicas do git somem quando há trechos; sem trecho nenhum (só modo, renome), ficam.
    if (line.kind === "meta") {
      if (!hasHunk) out.push({ kind: "line", index, line });
      return;
    }
    if (line.kind === "ctx") {
      run.push({ index, line });
      return;
    }
    flush(false);
    out.push({ kind: "line", index, line });
  });
  flush(true);
  return out;
}
