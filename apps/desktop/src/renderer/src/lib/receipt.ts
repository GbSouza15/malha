import type { NodeChanges } from "@malha/engine/types";
import type { ReceiptCheck, ReceiptCheckKind } from "../../../shared/api";
import { t } from "./i18n";

// O recibo de cada pedido e o que a Conversa sugere a partir dele: revisão quando a mudança é grande, regra quando
// você corrige o time, continuar quando o pedido não terminou.

export const receiptCheckLabel = (k: ReceiptCheckKind) => (k === "types" ? t("Tipos") : k === "lint" ? t("Lint") : t("Testes"));

/** "Testes 42 ✓" / "Tipos 3 erros" — o número que a ferramenta mostrou, quando mostrou. */
export function checkDetail(c: ReceiptCheck): string {
  const m = c.metrics ?? {};
  if (c.kind === "tests") {
    if (m.failed) return t("{n} falharam", { n: m.failed });
    if (m.passed !== undefined) return t("{n} passaram", { n: m.passed });
  } else if (m.errors) return m.errors === 1 ? t("1 erro") : t("{n} erros", { n: m.errors });
  return "";
}

/** Como a conferência mudou em relação ao recibo anterior. */
export type CheckTrend = "fixed" | "broke" | "same" | "new" | "unknown";
export function checkTrend(c: ReceiptCheck): CheckTrend {
  if (c.ok === null) return "unknown";
  if (c.before === null) return "new";
  if (c.before === c.ok) return "same";
  return c.ok ? "fixed" : "broke";
}

/** Mudança grande o bastante para valer uma revisão de outra pessoa do time. */
export const bigChange = (c: Pick<NodeChanges, "files" | "additions" | "deletions">) => c.additions + c.deletions >= 150 || c.files.length >= 8;

// ── Regra a partir de uma correção ──

/** A mensagem corrige o time ("não, …", "na verdade…", "eu disse…"). */
const CORRECTION = /^\s*(n[ãa]o|nope)\s*[,.!;:-]|^\s*n[ãa]o\s+era\b|\b(na verdade|eu (te )?(disse|falei|pedi)|j[áa] (te )?(disse|falei|pedi)|t[áa] errado|est[áa] errado|errou|de novo n[ãa]o)\b/i;
/** Uma instrução que vale para outras vezes. */
const GENERAL =
  /\b(sempre|nunca|jamais|toda vez|em vez de|ao inv[ée]s de|prefiro|prefira|evite|n[ãa]o (use|usa|fa[çc]a|faz|mexa|mexe|coloque|crie|adicione|rode|apague|commite|instale|invente|traduza))\b/i;
/** Vale por si só, mesmo sem ser correção. */
const ALWAYS = /\b(sempre|nunca|jamais|toda vez)\b/i;

const LEADING = /^\s*((n[ãa]o|nope|na verdade|olha|ei|ow)\s*[,.!;:-]\s*)+/i;

/**
 * Se a mensagem parece uma correção com uma instrução que vale para outras vezes, a regra sugerida (uma frase);
 * senão null. Ex.: "não, use pnpm em vez de npm" → "Use pnpm em vez de npm."
 */
export function ruleFromCorrection(text: string): string | null {
  const body = text.replace(/```[\s\S]*?```/g, " ").trim();
  if (!body || body.length > 1_000 || body.startsWith("/")) return null;
  const corrects = CORRECTION.test(body);
  const sentences = body.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  for (const s of sentences) {
    if (!GENERAL.test(s) || !(corrects || ALWAYS.test(s))) continue;
    let rule = s.replace(LEADING, "").replace(/\s*,?\s*por favor\b/gi, "").replace(/\s+/g, " ").trim();
    if (rule.split(" ").length < 3) continue;
    rule = rule.charAt(0).toUpperCase() + rule.slice(1);
    if (!/[.!?]$/.test(rule)) rule += ".";
    return rule.length > 200 ? `${rule.slice(0, 199)}…` : rule;
  }
  return null;
}

/** O pedido que volta a ser mandado para continuar um que não terminou. */
export const resumeText = (original: string) => t("Continue de onde parou. O pedido era: {text}", { text: original });
