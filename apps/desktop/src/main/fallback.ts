import type { FallbackSettings, Provider } from "../shared/api";

// Modelo reserva: quando o plano de uma fonte de IA chega ao limite (ou ela cai), outra continua o pedido.
// Aqui só a parte que não depende do Electron: reconhecer o erro, achar quando libera e escolher a próxima.

export const DEFAULT_FALLBACK: FallbackSettings = { mode: "auto", order: ["claude-code", "codex", "api"], backToFirst: true, onOutage: true };

export const PROVIDER_NAME: Record<Provider, string> = { "claude-code": "Claude Code", codex: "Codex", api: "API key da Anthropic" };

const LIMIT = /usage limit|hit your (?:usage )?limit|limit reached|rate.?limit|\b429\b|limite de uso|quota|out of (?:credits|extra usage)/i;
const OUTAGE = /overloaded|\b529\b|\b503\b|service unavailable|sobrecarregad|fora do ar|econnreset|etimedout|socket hang up/i;

/** "limit": o plano chegou ao limite. "outage": a fonte está sobrecarregada ou fora do ar. null: outro erro (não troca). */
export function classifyFailure(message: string): "limit" | "outage" | null {
  if (LIMIT.test(message)) return "limit";
  if (OUTAGE.test(message)) return "outage";
  return null;
}

/**
 * Quando o limite libera, se a mensagem disser: "resets 3pm", "try again at 3:05 PM", "libera às 15:00" ou o
 * instante em segundos ("…limit reached|1765900800"). Sem data: null.
 */
export function resetTimeOf(message: string, now = new Date()): Date | null {
  const epoch = /\|(\d{10})\b/.exec(message);
  if (epoch) return new Date(Number(epoch[1]) * 1000);
  const m = /(?:resets?|try again|libera)\s*(?:at|às|as|em)?\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(message);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  const ap = m[3]?.toLowerCase();
  if (ap === "pm" && h < 12) h += 12;
  if (ap === "am" && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  const at = new Date(now);
  at.setHours(h, min, 0, 0);
  if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
  return at;
}

/** As que vêm depois de `current` na ordem e estão prontas para uso (conectadas). */
export function nextProviders(order: readonly Provider[], current: Provider, ready: (p: Provider) => boolean): Provider[] {
  const i = order.indexOf(current);
  const after = i < 0 ? order : order.slice(i + 1);
  return after.filter((p) => p !== current && ready(p));
}

const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

/** A linha que fica na conversa no ponto da troca. */
export function switchNote(from: Provider, to: Provider, reason: "limit" | "outage", until: Date | null): string {
  const why = reason === "limit" ? `chegou ao limite do plano${until ? ` (libera às ${hhmm(until)})` : ""}` : "está sobrecarregado ou fora do ar";
  return `O ${PROVIDER_NAME[from]} ${why}. ${to === "api" ? "A API key da Anthropic" : `O ${PROVIDER_NAME[to]}`} continua, com a conversa e a mesma cópia do projeto.`;
}

/** O que quem assume recebe no começo do pedido: por que assumiu, a conversa resumida e onde ver o que já mudou. */
export function takeoverPreamble(from: Provider, reason: "limit" | "outage", history: string, alone: boolean): string {
  return [
    `Você está assumindo este pedido no lugar do ${PROVIDER_NAME[from]}, que ${reason === "limit" ? "chegou ao limite do plano" : "ficou fora do ar"} no meio do trabalho.`,
    "A pasta é a mesma: antes de continuar, veja o que já mudou (git status e git diff) e não refaça o que já está pronto.",
    ...(alone ? ["Os outros agentes do time não estão disponíveis agora: faça você mesmo o que faltar."] : []),
    ...(history.trim() ? ["", "A conversa até aqui (resumida):", history.trim()] : []),
    "",
    "O pedido:",
  ].join("\n");
}

/** Configuração gravada → a valer (ordem sem repetidos e com as três fontes). */
export function readFallback(raw: unknown): FallbackSettings {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const all: Provider[] = ["claude-code", "codex", "api"];
  const order = Array.isArray(o.order) ? o.order.filter((p): p is Provider => all.includes(p as Provider)) : [];
  const uniq = [...new Set([...order, ...all])];
  return {
    mode: o.mode === "ask" || o.mode === "stop" ? o.mode : "auto",
    order: uniq,
    backToFirst: o.backToFirst !== false,
    onOutage: o.onOutage !== false,
  };
}
