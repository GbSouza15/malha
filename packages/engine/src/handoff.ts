// A passagem entre etapas: o que a etapa anterior entregou, escrito do jeito mais curto que ainda diz tudo.
// Antes ia como JSON formatado (texto escapado, saída de comando inteira, até 128 KB): agora o texto vai como texto,
// a saída de comando fica com o começo e o fim (onde estão os erros) e o resto vira JSON compacto.

import { isReviewOutput } from "./review-loop.js";

/** Quanto de cada saída de comando passa adiante: o fim pesa mais, porque é lá que ficam o erro e o resumo. */
export const COMMAND_HEAD = 2_000;
export const COMMAND_TAIL = 6_000;
/** Teto da passagem inteira (uma etapa que escreveu um livro não enche a próxima). */
export const HANDOFF_MAX = 40_000;

/** Corta o meio, deixando claro quanto saiu. */
export function headTail(text: string, head: number, tail: number): string {
  if (text.length <= head + tail) return text;
  const cut = text.length - head - tail;
  return `${text.slice(0, head)}\n[… ${cut.toLocaleString("pt-BR")} caracteres cortados …]\n${text.slice(-tail)}`;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function isCommandOutput(v: Record<string, unknown>): boolean {
  return typeof v["stdout"] === "string" && typeof v["stderr"] === "string" && "exitCode" in v;
}

function isJoinOutput(v: Record<string, unknown>): v is { ok: unknown; results: Record<string, unknown>; failed?: unknown; conflicts?: unknown } {
  return isObj(v["results"]) && "ok" in v && "failed" in v;
}

/** Uma saída qualquer como texto enxuto. */
export function renderOutput(value: unknown): string {
  if (typeof value === "string") return value;
  if (!isObj(value)) return JSON.stringify(value) ?? "";
  const keys = Object.keys(value);
  // Agente sem saída estruturada: `{ text }`
  if (keys.length === 1 && typeof value["text"] === "string") return value["text"];
  // Revisão com volta: quem corrige recebe o que corrigir primeiro, e o relatório como contexto.
  if (isReviewOutput(value)) {
    if (value.aprovado) return `A revisão aprovou.\n\n${value.relatorio.trim()}`;
    const fix = value.correcoes.trim() || "(a revisão não listou as correções: veja o relatório)";
    return `A revisão reprovou. Corrija só o que está abaixo e entregue de novo.\n\n## O que corrigir\n${fix}\n\n## Relatório da revisão\n${value.relatorio.trim()}`;
  }
  if (isCommandOutput(value)) {
    const parts = [`Código de saída: ${value["exitCode"] ?? "(nenhum)"}${value["timedOut"] ? " (passou do tempo)" : ""}`];
    const out = String(value["stdout"]).trim();
    const err = String(value["stderr"]).trim();
    if (out) parts.push(`Saída:\n${headTail(out, COMMAND_HEAD, COMMAND_TAIL)}`);
    if (err) parts.push(`Erros:\n${headTail(err, COMMAND_HEAD, COMMAND_TAIL)}`);
    return parts.join("\n\n");
  }
  if (isJoinOutput(value)) {
    // Juntar: cada ramo com o seu título, em vez de um JSON aninhado
    const parts = Object.entries(value.results).map(([from, out]) => `## ${from}\n${renderOutput(out)}`);
    const failed = isObj(value.failed) ? Object.entries(value.failed) : [];
    if (failed.length) parts.push(`## Ramos que falharam\n${failed.map(([b, f]) => `- ${b}: ${isObj(f) ? String(f["message"] ?? f["reason"] ?? "") : String(f)}`).join("\n")}`);
    if (Array.isArray(value.conflicts) && value.conflicts.length) parts.push(`## Conflitos\n${JSON.stringify(value.conflicts)}`);
    return parts.join("\n\n");
  }
  return JSON.stringify(value);
}

/** O bloco do prompt com a saída da etapa anterior. */
export function handoffSection(prevId: string, prevOutput: unknown): string {
  const body = headTail(renderOutput(prevOutput), HANDOFF_MAX / 4, (HANDOFF_MAX * 3) / 4);
  return `# Saída do nó anterior (${prevId})\n${body}`;
}
