import type { ChatMessage } from "../../../shared/api";
import { inputTotal } from "@malha/engine/usage";
import { t } from "./i18n";
import { compact } from "./usageView";

// Quanto a conversa já custou e uma dica para gastar menos, quando ela vale a pena. Uma dica por vez, a mais útil.

export interface ConversationCost {
  usd: number;
  tokens: number;
  replies: number;
}

export function conversationCost(messages: ChatMessage[]): ConversationCost {
  let usd = 0;
  let tokens = 0;
  let replies = 0;
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    replies++;
    usd += m.costUsd;
    if (m.usage) tokens += inputTotal(m.usage) + m.usage.output;
  }
  return { usd, tokens, replies };
}

export interface EconomyTip {
  /** Para lembrar que o usuário já fechou esta dica nesta conversa. */
  id: "long" | "big" | "model";
  text: string;
}

/** A partir de quantas respostas a conversa é "longa": cada pedido relê o histórico inteiro. */
export const LONG_CONVERSATION = 12;
/** Um pedido que leu mais que isto de entrada provavelmente pediu coisa demais de uma vez. */
export const BIG_REQUEST_TOKENS = 200_000;
/** Um pedido acima disto num modelo grande: vale lembrar dos modelos menores. */
export const EXPENSIVE_REQUEST_USD = 1;

export function economyTip(messages: ChatMessage[], model: string | undefined): EconomyTip | null {
  const replies = messages.filter((m) => m.role === "assistant" && m.status === "completed");
  const last = replies.at(-1);
  if (!last) return null;
  const read = last.usage ? inputTotal(last.usage) : 0;
  if (read >= BIG_REQUEST_TOKENS)
    return { id: "big", text: t("O último pedido leu {n} tokens. Pedidos menores, com @arquivo apontando onde mexer, gastam bem menos.", { n: compact(read) }) };
  const big = /opus/i.test(model ?? "") || last.usage?.models?.some((x) => /opus/i.test(x));
  if (big && last.costUsd >= EXPENSIVE_REQUEST_USD)
    return { id: "model", text: t("Este pedido custou US$ {value} num modelo grande. Para tarefas simples, escolha um modelo menor nas configurações.", { value: last.costUsd.toFixed(2) }) };
  if (replies.length >= LONG_CONVERSATION)
    return { id: "long", text: t("Conversa longa: cada pedido relê todo o histórico. Mudou de assunto? Comece outra com /nova.") };
  return null;
}
