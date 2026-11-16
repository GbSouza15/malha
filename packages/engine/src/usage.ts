import type { TokenUsage } from "./types.js";

// Tokens de cada etapa num formato só, venha do Claude Code, do SDK ou do Codex. Puro (sem Node), para o app usar também.

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

export const EMPTY_USAGE: TokenUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/**
 * O uso que o Claude Code (CLI `result` ou mensagem de resultado do SDK) devolve. `modelUsage` soma também os
 * subagentes e diz os modelos; `usage` é só o agente principal, e fica de reserva.
 */
export function claudeUsage(usage: unknown, modelUsage?: unknown): TokenUsage | undefined {
  const per = modelUsage && typeof modelUsage === "object" ? Object.entries(modelUsage as Record<string, Record<string, unknown>>) : [];
  if (per.length) {
    const total = per.reduce<TokenUsage>(
      (acc, [, m]) => ({
        input: acc.input + num(m?.["inputTokens"]),
        output: acc.output + num(m?.["outputTokens"]),
        cacheRead: acc.cacheRead + num(m?.["cacheReadInputTokens"]),
        cacheWrite: acc.cacheWrite + num(m?.["cacheCreationInputTokens"]),
      }),
      { ...EMPTY_USAGE },
    );
    // O modelo que mais trabalhou primeiro
    const models = per.sort(([, a], [, b]) => num(b?.["outputTokens"]) - num(a?.["outputTokens"])).map(([name]) => name);
    return hasTokens(total) ? { ...total, models } : undefined;
  }
  const u = usage as Record<string, unknown> | undefined;
  if (!u || typeof u !== "object") return undefined;
  const total = { input: num(u["input_tokens"]), output: num(u["output_tokens"]), cacheRead: num(u["cache_read_input_tokens"]), cacheWrite: num(u["cache_creation_input_tokens"]) };
  return hasTokens(total) ? total : undefined;
}

/** O `usage` do `turn.completed` do Codex: a entrada já inclui o que veio do cache. */
export function codexUsage(usage: unknown): TokenUsage | undefined {
  const u = usage as Record<string, unknown> | undefined;
  if (!u || typeof u !== "object") return undefined;
  const cached = num(u["cached_input_tokens"]);
  const total = {
    input: Math.max(0, num(u["input_tokens"]) - cached),
    output: num(u["output_tokens"]),
    cacheRead: cached,
    cacheWrite: num(u["cache_write_input_tokens"]),
  };
  return hasTokens(total) ? total : undefined;
}

export const hasTokens = (u: TokenUsage) => u.input + u.output + u.cacheRead + u.cacheWrite > 0;

export function addUsage(a: TokenUsage | undefined, b: TokenUsage | undefined): TokenUsage | undefined {
  if (!a) return b;
  if (!b) return a;
  const models = [...new Set([...(a.models ?? []), ...(b.models ?? [])])];
  return { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite, ...(models.length ? { models } : {}) };
}

/** Tudo o que o modelo leu: o novo, o escrito no cache e o lido do cache. */
export const inputTotal = (u: TokenUsage) => u.input + u.cacheRead + u.cacheWrite;

/** Quanto da entrada veio do cache (0 a 1); sem entrada, null. */
export function cacheShare(u: TokenUsage): number | null {
  const all = inputTotal(u);
  return all > 0 ? u.cacheRead / all : null;
}

/** Soma o uso de todos os `node.finished` de uma lista de eventos (por etapa e no total). */
export function usageOfEvents(events: Array<{ type: string; nodeId?: string; usage?: TokenUsage }>): { total?: TokenUsage; byNode: Record<string, TokenUsage> } {
  const byNode: Record<string, TokenUsage> = {};
  let total: TokenUsage | undefined;
  for (const e of events) {
    if (e.type !== "node.finished" || !e.usage || !e.nodeId) continue;
    byNode[e.nodeId] = addUsage(byNode[e.nodeId], e.usage)!;
    total = addUsage(total, e.usage);
  }
  return { ...(total ? { total } : {}), byNode };
}
