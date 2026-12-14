// Instruções de um agente: o que costuma fazer um agente acertar mais. "O que falta" é uma conferência simples, sem IA:
// procura as quatro partes (o que faz, como trabalha, o que devolve, o que não faz) pelos títulos ou por palavras comuns.

export type InstructionPart = "does" | "how" | "returns" | "limits";
export const INSTRUCTION_PARTS: readonly InstructionPart[] = ["does", "how", "returns", "limits"];

/** Os títulos que o "Melhorar com IA" e os modelos usam (a primeira parte, "o que faz", é o parágrafo de abertura). */
export const PART_TITLES: Record<Exclude<InstructionPart, "does">, string> = {
  how: "Como trabalha",
  returns: "O que devolve",
  limits: "O que não faz",
};

const HEADING: Record<Exclude<InstructionPart, "does">, RegExp> = {
  how: /^\s*(#+\s*)?(como (ele )?trabalha|passos|how it works|how (it|he|she|they) works?|steps)\s*:?\s*$/im,
  returns: /^\s*(#+\s*)?(o que (ele )?devolve|o que (ele )?responde|resposta|what it returns|output|returns)\s*:?\s*$/im,
  limits: /^\s*(#+\s*)?(o que (ele )?não faz|limites|what it does(n't| not) do|limits|don'?ts)\s*:?\s*$/im,
};

const HINTS: Record<Exclude<InstructionPart, "does">, RegExp> = {
  how: /\b(primeiro|em seguida|passo|confere|verifica|lê o|lê a|first|then|step|checks?|reads?)\b/i,
  returns: /\b(devolve|responde|resposta|retorna|formato|tabela|resumo|relatório|lista (os|as|de)|aponta|returns?|reply|replies|answer|format|report|summary|table)\b/i,
  limits: /(\bnão (faz|deve|altera|edita|mexe|muda|commita|apaga|inventa|roda)|\bnunca\b|\bsem (alterar|mudar|editar|mexer)|\bevite\b|\bdon'?t\b|\bdo not\b|\bnever\b|\bwithout (changing|editing)|\bavoid\b)/i,
};

const words = (text: string) => text.split(/\s+/).filter((w) => /\p{L}/u.test(w)).length;

/** Quais das quatro partes o texto já tem. */
export function instructionParts(text: string): Record<InstructionPart, boolean> {
  const body = text.trim();
  const bullets = body.split("\n").filter((l) => /^\s*([-*•]|\d+[.)])\s+\S/.test(l)).length;
  return {
    does: words(body) >= 3,
    how: HEADING.how.test(body) || bullets >= 2 || HINTS.how.test(body),
    returns: HEADING.returns.test(body) || HINTS.returns.test(body),
    limits: HEADING.limits.test(body) || HINTS.limits.test(body),
  };
}

/** Curto demais para o que o agente faz: quem mexe no código precisa de mais orientação do que quem só lê. */
export function instructionTooShort(text: string, mode: "ask" | "auto" | "readonly"): number | null {
  const n = words(text);
  if (n === 0) return null;
  return n < (mode === "readonly" ? 20 : 30) ? n : null;
}

/** O texto em blocos (um título e as linhas dele), para mostrar a proposta organizada. */
export function instructionSections(text: string): Array<{ title?: string; lines: string[] }> {
  const out: Array<{ title?: string; lines: string[] }> = [];
  let cur: { title?: string; lines: string[] } = { lines: [] };
  const titles = [...Object.values(PART_TITLES), "How it works", "What it returns", "What it doesn't do", "What it does not do"].map((t) => t.toLowerCase());
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const bare = line.replace(/^#+\s*/, "").replace(/:$/, "");
    if (titles.includes(bare.toLowerCase()) || /^#+\s/.test(line)) {
      if (cur.title || cur.lines.length) out.push(cur);
      cur = { title: bare, lines: [] };
      continue;
    }
    cur.lines.push(line.replace(/^([-*•]|\d+[.)])\s+/, ""));
  }
  if (cur.title || cur.lines.length) out.push(cur);
  return out;
}

/** O que o "Melhorar com IA" devolve. */
export interface ImprovedAgent {
  /** As instruções organizadas nas quatro partes. */
  purpose: string;
  /** Quando quem conversa com você deve chamar este agente. */
  when: string;
  /** O modo sugerido: quem só revisa ou explica fica em "Só ler". */
  mode: "ask" | "auto" | "readonly";
  /** O que ele leu do projeto para escrever (arquivos e pastas). */
  read: string[];
}

/** O pedido para melhorar as instruções de um agente (o que a tela manda). */
export interface ImproveAgentInput {
  name: string;
  purpose: string;
  mode: "ask" | "auto" | "readonly";
  provider: "claude" | "codex";
  model?: string | null;
  projectId?: string;
  cwd?: string;
  /** Um ajuste pedido em cima da proposta anterior ("também olhar se loga dados pessoais"). */
  adjust?: string;
  /** A proposta anterior, quando é um ajuste. */
  previous?: string;
}

/** A saída do agente redator validada, ou um erro em português. */
export function readImproved(out: unknown): ImprovedAgent {
  const o = out as Partial<Record<keyof ImprovedAgent, unknown>> | null;
  const purpose = typeof o?.purpose === "string" ? o.purpose.trim() : "";
  if (!purpose) throw new Error("a IA não devolveu as instruções: tente de novo");
  const mode = o?.mode === "auto" || o?.mode === "readonly" ? o.mode : "ask";
  return {
    purpose: purpose.slice(0, 8000),
    when: typeof o?.when === "string" ? o.when.replace(/\s+/g, " ").trim().slice(0, 300) : "",
    mode,
    read: Array.isArray(o?.read) ? o.read.filter((x): x is string => typeof x === "string").map((x) => x.slice(0, 120)).slice(0, 12) : [],
  };
}
