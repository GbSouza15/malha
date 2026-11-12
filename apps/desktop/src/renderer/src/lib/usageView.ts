import type { PlanWindow, UsageDay } from "../../../shared/api";
import { intlLocale, t } from "./i18n";

// Contas da tela de Uso, sem nada de interface.

/** "5 horas", "Semanal", "30 dias" (com o modelo, quando a janela é de um só). */
export function windowLabel(w: Pick<PlanWindow, "minutes" | "model">): string {
  const base =
    w.minutes === 300
      ? t("5 horas")
      : w.minutes === 10080
        ? t("Semanal")
        : w.minutes === 43200
          ? t("Mensal (30 dias)")
          : w.minutes
            ? w.minutes % 1440 === 0
              ? t("{n} dias", { n: w.minutes / 1440 })
              : t("{n} horas", { n: Math.round(w.minutes / 60) })
            : t("Limite");
  return w.model ? `${base} · ${w.model}` : base;
}

/** "5h", "sem.", "30d": para o espaço pequeno da barra lateral. */
export function windowShort(w: Pick<PlanWindow, "minutes" | "model">): string {
  const base = w.minutes === 300 ? "5h" : w.minutes === 10080 ? t("sem.") : w.minutes === 43200 ? t("mês") : w.minutes ? `${Math.round(w.minutes / 1440)}d` : t("lim.");
  return w.model ? `${base} ${w.model}` : base;
}

/** "volta em 2 h 5 min", "volta em 4 dias". */
export function resetText(resetsAt: string | null, now = Date.now()): string {
  if (!resetsAt) return "";
  const ms = Date.parse(resetsAt) - now;
  if (!Number.isFinite(ms)) return "";
  if (ms <= 0) return t("já voltou");
  const min = Math.round(ms / 60_000);
  if (min < 60) return t("volta em {min} min", { min });
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? t("volta em {h} h {m} min", { h, m: min % 60 }) : t("volta em {h} h", { h });
  const d = Math.round(h / 24);
  return d > 1 ? t("volta em {d} dias", { d }) : t("volta em 1 dia");
}

export const PLAN_NAME: Record<string, string> = { free: "Free", go: "Go", plus: "Plus", pro: "Pro", max: "Max", team: "Team", business: "Business", enterprise: "Enterprise", edu: "Edu" };
export const planName = (p: string | null) => (p ? (PLAN_NAME[p.toLowerCase()] ?? p) : "");

/** "58,0 mi", "155 mil", "942". */
export function compact(n: number): string {
  const one = (x: number) => (intlLocale() === "pt-BR" ? x.toFixed(1).replace(".", ",") : x.toFixed(1));
  if (n >= 1_000_000_000) return t("{n} bi", { n: one(n / 1_000_000_000) });
  if (n >= 1_000_000) return t("{n} mi", { n: one(n / 1_000_000) });
  if (n >= 1_000) return t("{n} mil", { n: Math.round(n / 1_000) });
  return String(n);
}

const localDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export interface PeriodTotals {
  /** Entrada + saída, sem as leituras de cache (que custam bem menos e dominariam o número). */
  tokens: number;
  cacheRead: number;
  responses: number;
}

/** Soma dos últimos `days` dias, contando hoje. */
export function totals(rows: UsageDay[], days: number, now = new Date()): PeriodTotals {
  const start = new Date(now);
  start.setDate(start.getDate() - (days - 1));
  const from = localDate(start);
  const out: PeriodTotals = { tokens: 0, cacheRead: 0, responses: 0 };
  for (const r of rows) {
    if (r.date < from) continue;
    out.tokens += r.input + r.output;
    out.cacheRead += r.cacheRead;
    out.responses += r.responses;
  }
  return out;
}

/** Uma coluna por dia, nos últimos `days` dias (dias sem uso entram zerados, para o eixo do tempo ser honesto). */
export function dailySeries(rows: UsageDay[], days = 30, now = new Date()): Array<{ date: string; tokens: number; responses: number }> {
  const byDate = new Map<string, { tokens: number; responses: number }>();
  for (const r of rows) {
    const d = byDate.get(r.date) ?? { tokens: 0, responses: 0 };
    d.tokens += r.input + r.output;
    d.responses += r.responses;
    byDate.set(r.date, d);
  }
  const out: Array<{ date: string; tokens: number; responses: number }> = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    const date = localDate(d);
    out.push({ date, ...(byDate.get(date) ?? { tokens: 0, responses: 0 }) });
  }
  return out;
}

export interface ModelRow {
  model: string;
  tokens7: number;
  tokens30: number;
  responses30: number;
}

/** Por modelo, do mais usado no mês para o menos. */
export function byModel(rows: UsageDay[], now = new Date()): ModelRow[] {
  const start = new Date(now);
  start.setDate(start.getDate() - 6);
  const weekFrom = localDate(start);
  const map = new Map<string, ModelRow>();
  for (const r of rows) {
    const m = map.get(r.model) ?? { model: r.model, tokens7: 0, tokens30: 0, responses30: 0 };
    const t = r.input + r.output;
    m.tokens30 += t;
    m.responses30 += r.responses;
    if (r.date >= weekFrom) m.tokens7 += t;
    map.set(r.model, m);
  }
  return [...map.values()].sort((a, b) => b.tokens30 - a.tokens30);
}

/** "6 nov": a data curta do gráfico. */
export function shortDate(date: string): string {
  const [, m, d] = date.split("-");
  const MONTHS = [t("{d} jan"), t("{d} fev"), t("{d} mar"), t("{d} abr"), t("{d} mai"), t("{d} jun"), t("{d} jul"), t("{d} ago"), t("{d} set"), t("{d} out"), t("{d} nov"), t("{d} dez")];
  return (MONTHS[Number(m) - 1] ?? "{d}").replace("{d}", String(Number(d)));
}
