import type { UsageDay } from "../../../shared/api";
import { intlLocale, t } from "./i18n";

// Tela de início: as preferências e as contas de uso. O fundo é sempre a foto do dia.

/** "full": a foto passeia devagar; "off": parada. */
export type Motion = "full" | "off";

export interface HomePrefs {
  motion: Motion;
  widgets: { clock: boolean; launcher: boolean; usage: boolean };
  /** Abrir o app direto na tela de início. */
  onStart: boolean;
}

export const DEFAULT_HOME_PREFS: HomePrefs = {
  motion: "full",
  widgets: { clock: true, launcher: true, usage: true },
  onStart: true,
};

// Chave nova: as preferências das versões com várias cenas não valem mais.
const KEY = "malha.home.v3";

export function loadHomePrefs(): HomePrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<HomePrefs> | null;
    if (!raw || typeof raw !== "object") return DEFAULT_HOME_PREFS;
    // Preferências antigas: "background" não existe mais e o movimento "leve" vira o normal
    const { background: _old, ...rest } = raw as Partial<HomePrefs> & { background?: unknown };
    const motion: Motion = raw.motion === "off" ? "off" : "full";
    return { ...DEFAULT_HOME_PREFS, ...rest, motion, widgets: { ...DEFAULT_HOME_PREFS.widgets, ...(raw.widgets ?? {}) } };
  } catch {
    return DEFAULT_HOME_PREFS;
  }
}

export function saveHomePrefs(p: HomePrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* sem armazenamento: só não lembra */
  }
}

export function greeting(d = new Date()): string {
  const h = d.getHours();
  return h < 5 ? t("Boa madrugada") : h < 12 ? t("Bom dia") : h < 18 ? t("Boa tarde") : t("Boa noite");
}

// ── Custo estimado pelo preço da API ─────────────────────────────────────

/** US$ por milhão de tokens: entrada, saída e leitura de cache. Do mais específico para o mais geral. */
const PRICES: Array<[match: string, input: number, output: number, cacheRead: number]> = [
  ["fable-5-2", 8, 40, 0.2],
  ["mythos-5-2", 8, 40, 0.2],
  ["fable-5-1", 10, 50, 0.25],
  ["mythos-5-1", 10, 50, 0.25],
  ["fable-5", 10, 50, 1],
  ["opus-5-5", 4, 20, 0.2],
  ["opus-5", 5, 25, 0.5],
  ["opus-4-8", 5, 25, 0.5],
  ["opus-4-7", 5, 25, 0.5],
  ["opus-4-6", 5, 25, 0.5],
  ["sonnet-5-5", 2, 10, 0.1],
  ["sonnet-5", 2, 10, 0.2],
  ["sonnet-4-6", 3, 15, 0.3],
  ["haiku-5-5", 0.1, 0.5, 0.01],
  ["haiku-4-5", 1, 5, 0.1],
];

export function priceOf(model: string): { input: number; output: number; cacheRead: number } | null {
  const m = model.toLowerCase().replace(/\./g, "-");
  const hit = PRICES.find(([k]) => m.includes(k));
  return hit ? { input: hit[1], output: hit[2], cacheRead: hit[3] } : null;
}

const localDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export interface SpendSummary {
  /** Entrada + saída. */
  tokens: number;
  usd: number;
  /** Modelos sem preço conhecido: os tokens contam, o valor não. */
  unpriced: string[];
}

/** Quanto o uso do Claude teria custado na API, nos últimos `days` dias (contando hoje). */
export function claudeSpend(rows: UsageDay[], days: number, now = new Date()): SpendSummary {
  const start = new Date(now);
  start.setDate(start.getDate() - (days - 1));
  const from = localDate(start);
  const out: SpendSummary = { tokens: 0, usd: 0, unpriced: [] };
  for (const r of rows) {
    if (r.date < from) continue;
    out.tokens += r.input + r.output;
    const p = priceOf(r.model);
    if (!p) {
      if (!out.unpriced.includes(r.model)) out.unpriced.push(r.model);
      continue;
    }
    // A entrada já inclui o que foi escrito no cache; a escrita custa a mais 0,25× (5 min) ou 1× (1 hora) a entrada.
    const writeExtra = (r.cacheWrite5m ?? 0) * 0.25 + (r.cacheWrite1h ?? 0) * 1;
    out.usd += ((r.input + writeExtra) * p.input + r.output * p.output + r.cacheRead * p.cacheRead) / 1_000_000;
  }
  return out;
}

export const usd = (n: number) => {
  // Em português: "US$ 1.234" e "US$ 12,34"; em inglês: "$1,234" e "$12.34".
  const loc = intlLocale();
  if (loc === "en-US") return n >= 100 ? `$${Math.round(n).toLocaleString(loc)}` : `$${n.toFixed(2)}`;
  return n >= 100 ? `US$ ${Math.round(n).toLocaleString(loc)}` : `US$ ${n.toFixed(2).replace(".", ",")}`;
};
