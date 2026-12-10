import type { ConflictFile } from "../../../shared/api";

// O arquivo em conflito montado com as escolhas de cada bloco (puro, para testar).

/** Os índices dos blocos em conflito de um arquivo (na ordem dos segmentos). */
export const conflictBlocks = (f: ConflictFile): number[] => f.segments.flatMap((s, i) => (s.kind === "conflict" ? [i] : []));

/** O conteúdo final do arquivo, com a escolha de cada bloco (null se faltar decidir algum). */
export function buildContent(f: ConflictFile, chosen: Record<number, string[]> | undefined): string | null {
  const crlf = f.content.includes("\r\n");
  const out: string[] = [];
  for (let i = 0; i < f.segments.length; i++) {
    const s = f.segments[i]!;
    if (s.kind === "text") out.push(...s.lines);
    else {
      const lines = chosen?.[i];
      if (!lines) return null;
      out.push(...lines.map((l) => (crlf && !l.endsWith("\r") ? `${l}\r` : l)));
    }
  }
  return out.join("\n");
}
