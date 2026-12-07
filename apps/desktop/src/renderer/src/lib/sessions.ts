import type { ActiveRunInfo, ConversationSummary } from "../../../shared/api";
import { t } from "./i18n";

// A barra de sessões da Conversa: cada conversa ativa de cada projeto é uma sessão, com o estado dela à vista.

export type SessionStatus = "waiting" | "working" | "ready";

/** Precisa de você (uma aprovação ou permissão esperando), trabalhando ou pronta para o próximo pedido. */
export function sessionStatus(conv: Pick<ConversationSummary, "id" | "busy">, actives: readonly Pick<ActiveRunInfo, "conversationId" | "waiting">[]): SessionStatus {
  const run = actives.find((r) => r.conversationId === conv.id);
  if (run && run.waiting > 0) return "waiting";
  if (run || conv.busy) return "working";
  return "ready";
}

/** As sessões que aparecem na barra: as ativas, as mais recentes primeiro, até `max`. */
export function visibleSessions<T extends Pick<ConversationSummary, "state" | "updatedAt">>(list: readonly T[], max = 8): T[] {
  return list
    .filter((c) => c.state === "active")
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, max);
}

/** "agora", "5 min", "3 h", "2 d": quanto tempo desde a última mudança. */
export function ago(iso: string, now = Date.now()): string {
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 60_000) return t("agora");
  const min = Math.floor(ms / 60_000);
  if (min < 60) return t("{n} min", { n: min });
  const h = Math.floor(min / 60);
  if (h < 24) return t("{n} h", { n: h });
  return t("{n} d", { n: Math.floor(h / 24) });
}

/** A sessão do atalho Ctrl+N (1 a 9), na ordem em que aparecem na barra. */
export function sessionAt<T>(groups: readonly (readonly T[])[], n: number): T | undefined {
  if (n < 1 || n > 9) return undefined;
  return groups.flat()[n - 1];
}
