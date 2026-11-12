import { readClaudePlanUsage } from "@malha/runner-agent-sdk";
import { findCodex, readCodexStatus, type CodexInstall } from "@malha/runner-codex";
import type { ProviderPlan, UsageDay, UsagePlans } from "../shared/api";
import { findOnPath } from "./models";
import { scanUsageLogs } from "./usage-logs";

// Limites das assinaturas (lidos dos próprios Claude Code e Codex, sem gastar nada) e consumo nos registros locais.

const empty = (problem: string, extra: Partial<ProviderPlan> = {}): ProviderPlan => ({
  available: false,
  signedIn: false,
  plan: null,
  version: null,
  windows: [],
  problem,
  models: [],
  ...extra,
});

async function claudePlan(): Promise<ProviderPlan> {
  const exe = findOnPath("claude");
  if (!exe) return empty("Não encontrei o Claude Code neste computador.");
  try {
    const u = await readClaudePlanUsage({ executable: exe });
    return {
      available: true,
      signedIn: u.plan !== null || u.available,
      plan: u.plan,
      version: null,
      windows: u.windows,
      problem: u.available ? null : "Esta conta não informa limites de plano (ela usa uma chave de API ou ainda não entrou no claude).",
      models: [],
    };
  } catch (err) {
    return { ...empty(`Não consegui ler os limites: ${err instanceof Error ? err.message : String(err)}`), available: true, signedIn: true };
  }
}

let codexInstall: Promise<CodexInstall | null> | null = null;

async function codexPlan(): Promise<ProviderPlan> {
  codexInstall ??= findCodex();
  const install = await codexInstall;
  if (!install) {
    codexInstall = null; // pode ser instalado com o app aberto
    return empty("Não encontrei o Codex neste computador. Instale o app Codex ou rode: npm install -g @openai/codex");
  }
  try {
    const s = await readCodexStatus(install.executable);
    return {
      available: true,
      signedIn: s.signedIn,
      plan: s.plan,
      version: install.version,
      windows: s.windows.map((w) => ({ minutes: w.minutes, usedPercent: w.usedPercent, resetsAt: w.resetsAt })),
      problem: s.signedIn ? null : "O Codex está instalado, mas ninguém entrou nele: abra o app Codex ou rode codex login.",
      models: s.models,
    };
  } catch (err) {
    return { ...empty(`Não consegui falar com o Codex: ${err instanceof Error ? err.message : String(err)}`), available: true, version: install.version };
  }
}

const PLANS_TTL_MS = 60_000;
let plansCache: { at: number; value: Promise<UsagePlans> } | null = null;

/** Abrir o Claude Code e o Codex leva alguns segundos: guarda por um minuto, salvo se pedirem de novo. */
export function readPlans(refresh = false): Promise<UsagePlans> {
  if (!refresh && plansCache && Date.now() - plansCache.at < PLANS_TTL_MS) return plansCache.value;
  const value = Promise.all([claudePlan(), codexPlan()]).then(([claude, codex]) => ({ claude, codex, readAt: new Date().toISOString() }));
  plansCache = { at: Date.now(), value };
  return value;
}

/** O app sem permissão de usar assinaturas (o produto com API key): nada a ler. */
export function plansNotAllowed(): UsagePlans {
  const why = "Este app usa a sua API key: os limites de assinatura só valem no uso pessoal.";
  return { claude: empty(why), codex: empty(why), readAt: new Date().toISOString() };
}

const DAY_MS = 86_400_000;

export async function readLogs(): Promise<{ claude: UsageDay[]; codex: UsageDay[] }> {
  const since = Date.now() - 30 * DAY_MS;
  const [claude, codex] = await Promise.all([scanUsageLogs("claude", since), scanUsageLogs("codex", since)]);
  return { claude, codex };
}
