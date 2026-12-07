import { t } from "./i18n";
import { classifyDiffLine, type DiffLineKind } from "./runview";

// Revisão no diff: você comenta linhas do que o time mudou e os comentários voltam a quem lidera, num pedido só.

export interface DiffComment {
  id: string;
  path: string;
  /** Número da linha no arquivo novo ("new") ou, numa linha removida, no antigo ("old"). */
  line: number;
  side: "new" | "old";
  /** A linha do diff comentada (com o + ou −), para o agente achar mesmo se a numeração mudar. */
  code: string;
  text: string;
}

export interface NumberedLine {
  text: string;
  kind: DiffLineKind;
  old?: number;
  new?: number;
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** Numera as linhas de um arquivo do diff (antes e depois), pelos cabeçalhos "@@". */
export function numberLines(lines: string[]): NumberedLine[] {
  let oldN = 0;
  let newN = 0;
  let inHunk = false;
  return lines.map((text) => {
    const hunk = HUNK.exec(text);
    if (hunk) {
      oldN = Number(hunk[1]);
      newN = Number(hunk[2]);
      inHunk = true;
      return { text, kind: "hunk" as const };
    }
    if (!inHunk || text.startsWith("\\")) return { text, kind: "meta" as const };
    const kind = classifyDiffLine(text);
    if (kind === "add") return { text, kind, new: newN++ };
    if (kind === "del") return { text, kind, old: oldN++ };
    if (kind === "ctx") return { text, kind, old: oldN++, new: newN++ };
    return { text, kind };
  });
}

/** Onde um comentário fica: a linha nova, se houver; senão a antiga (linha removida). */
export function anchorOf(l: NumberedLine): { line: number; side: "new" | "old" } | null {
  if (l.new !== undefined) return { line: l.new, side: "new" };
  if (l.old !== undefined) return { line: l.old, side: "old" };
  return null;
}

/** O pedido que leva os comentários ao time. */
export function reviewMessage(comments: DiffComment[]): string {
  const byFile = new Map<string, DiffComment[]>();
  for (const c of comments) byFile.set(c.path, [...(byFile.get(c.path) ?? []), c]);
  const parts: string[] = [];
  let n = 0;
  for (const [path, list] of byFile) {
    for (const c of [...list].sort((a, b) => a.line - b.line)) {
      n++;
      const where = c.side === "new" ? t("linha {n}", { n: c.line }) : t("linha {n} do arquivo antigo (removida)", { n: c.line });
      const code = c.code.length > 300 ? `${c.code.slice(0, 300)}…` : c.code;
      parts.push(`${n}. \`${path}\`, ${where}:\n   ${code.trim() ? `\`${code.replace(/`/g, "'")}\`` : t("(linha em branco)")}\n   ${c.text.trim().replace(/\n/g, "\n   ")}`);
    }
  }
  return t("Revisei o diff desta sessão. Ajuste estes pontos (cada um diz o arquivo, a linha e o trecho):\n\n{items}", { items: parts.join("\n\n") });
}
