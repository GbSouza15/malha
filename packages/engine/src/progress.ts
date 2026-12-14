import type { AgentDraft, AgentProgress } from "./types.js";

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

/**
 * Junta os pedaços do modelo (`stream_event` do Claude Code, com mensagens parciais ligadas) no rascunho do passo
 * atual. Devolve o rascunho quando ele muda. Pedaços de um subagente (com `parent_tool_use_id`) ficam de fora.
 */
export function draftStream(): (msg: unknown) => AgentDraft | undefined {
  let kind: AgentDraft["kind"] | undefined;
  let text = "";
  return (msg) => {
    const m = msg as { type?: string; parent_tool_use_id?: string | null; event?: { type?: string; content_block?: { type?: string }; delta?: { type?: string; text?: string; thinking?: string } } };
    if (m?.type !== "stream_event" || m.parent_tool_use_id || !m.event) return undefined;
    const e = m.event;
    if (e.type === "content_block_start") {
      const t = e.content_block?.type;
      kind = t === "text" ? "text" : t === "thinking" || t === "redacted_thinking" ? "thinking" : undefined;
      text = "";
      return kind === "thinking" ? { kind, text: "" } : undefined;
    }
    if (e.type === "content_block_delta" && kind) {
      const piece = e.delta?.type === "text_delta" ? e.delta.text : e.delta?.type === "thinking_delta" ? e.delta.thinking : undefined;
      if (!piece) return undefined;
      if (text.length < MAX_DRAFT_CHARS) text += piece;
      return { kind, text: kind === "thinking" ? "" : text };
    }
    if (e.type === "content_block_stop") kind = undefined;
    return undefined;
  };
}

/** O rascunho que vai para a tela não passa disto (a resposta inteira chega no fim, de todo jeito). */
export const MAX_DRAFT_CHARS = 60_000;

/**
 * Compactação da conversa: quando o contexto de uma sessão passa do limite, o começo vira um resumo e a sessão segue.
 * O limite padrão espera o contexto quase encher (com modelos de 1 milhão, cada mensagem relê quase tudo); com esta
 * janela, compacta perto de 150 mil tokens, no CLI e no SDK. Menos que isso não deixa folga para um pedido que lê
 * muito por rodada: o contexto enche de novo logo depois de compactar e a compactação desiste.
 */
export const COMPACT_ENV: Readonly<Record<string, string>> = { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "150k" };

/** O mesmo limite no Codex (`-c model_auto_compact_token_limit=…`). */
export const CODEX_COMPACT_TOKENS = 150_000;

/** O Claude Code desistiu de compactar: o contexto enche de novo logo depois de cada compactação. */
export const COMPACT_THRASH = /autocompact is thrashing/i;
export const COMPACT_THRASH_TEXT =
  "A conversa enchia de novo logo depois de cada compactação: um arquivo ou uma saída de comando grande demais. Peça em partes menores ou comece uma sessão nova.";

/** A mensagem de erro do Claude Code, em português quando é o caso de compactação que não para. */
export const explainCompactThrash = (text: string): string | null => (COMPACT_THRASH.test(text) ? COMPACT_THRASH_TEXT : null);

/** O passo "Compact <antes> <depois>" (tokens) que vira, na conversa, "Compactou a conversa · 20 mil → 2 mil tokens". */
export const COMPACT_STEP = "Compact";

/**
 * Uma mensagem `system` do Claude Code (stream-json ou SDK): a marca de compactação vira um passo visível; o resto
 * não aparece.
 */
export function progressFromSystem(msg: unknown): AgentProgress | null {
  const m = (msg && typeof msg === "object" ? msg : {}) as { type?: string; subtype?: string; compact_metadata?: { pre_tokens?: unknown; post_tokens?: unknown } };
  if (m.type !== "system" || m.subtype !== "compact_boundary") return null;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);
  const pre = n(m.compact_metadata?.pre_tokens);
  const post = n(m.compact_metadata?.post_tokens);
  return { kind: "tool", text: pre !== null && post !== null ? `${COMPACT_STEP} ${pre} ${post}` : COMPACT_STEP };
}

