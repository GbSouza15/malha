import type { AgentProgress } from "./types.js";

// Extração dos "passos" visíveis de um agente a partir de blocos de conteúdo da API da Anthropic
// (texto e uso de ferramenta). Comum a todos os runners: o do CLI lê do stream, o do SDK das mensagens.

const MAX_PROGRESS_CHARS = 4000;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** Resumo de uma ferramenta chamada: o parâmetro que mais diz o que ela está fazendo. */
export function summarizeToolInput(name: string, input: unknown): string {
  const obj = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  for (const key of ["file_path", "command", "pattern", "path", "url", "query", "description", "prompt"]) {
    if (typeof obj[key] === "string") return `${name} ${clip(obj[key], 200)}`;
  }
  const raw = JSON.stringify(input ?? {});
  return raw === "{}" ? name : `${name} ${clip(raw, 160)}`;
}

/** Passos de uma mensagem do assistente: cada bloco `text` (não vazio) e cada `tool_use`, na ordem. */
export function progressFromBlocks(content: unknown): AgentProgress[] {
  if (!Array.isArray(content)) return [];
  const out: AgentProgress[] = [];
  for (const block of content as Array<{ type?: string; text?: string; name?: string; input?: unknown }>) {
    if (block.type === "text" && block.text?.trim()) {
      out.push({ kind: "text", text: clip(block.text.trim(), MAX_PROGRESS_CHARS) });
    } else if (block.type === "tool_use" && block.name) {
      out.push({ kind: "tool", text: summarizeToolInput(block.name, block.input) });
    }
  }
  return out;
}
