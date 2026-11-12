import type { MergeSegment } from "@malha/engine/types";

// Montar o arquivo final de um merge a partir das escolhas de cada bloco de conflito.

export type BlockChoice = { kind: "ours" } | { kind: "theirs" } | { kind: "both" } | { kind: "custom"; text: string };

export function blockLines(seg: Extract<MergeSegment, { kind: "conflict" }>, c: BlockChoice): string[] {
  switch (c.kind) {
    case "ours":
      return seg.ours;
    case "theirs":
      return seg.theirs;
    case "both":
      return [...seg.ours, ...seg.theirs];
    case "custom":
      return c.text === "" ? [] : c.text.split("\n");
  }
}

/** O conteúdo final, ou null se algum bloco ainda não tem escolha. */
export function buildMerged(segments: MergeSegment[], choices: Record<number, BlockChoice>): string | null {
  const out: string[] = [];
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i]!;
    if (s.kind === "text") out.push(...s.lines);
    else {
      const c = choices[i];
      if (!c) return null;
      out.push(...blockLines(s, c));
    }
  }
  return out.join("\n");
}
