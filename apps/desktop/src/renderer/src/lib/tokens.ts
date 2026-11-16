import type { TokenUsage } from "@malha/engine/types";
import { cacheShare, inputTotal } from "@malha/engine/usage";
import { t } from "./i18n";
import { compact } from "./usageView";

/** "12 mil tokens · 85% do cache": o que cabe numa linha. */
export function tokensText(u: TokenUsage | undefined): string {
  if (!u) return "";
  const share = cacheShare(u);
  const total = t("{n} tokens", { n: compact(inputTotal(u) + u.output) });
  return share === null ? total : `${total} · ${t("{p}% do cache", { p: Math.round(share * 100) })}`;
}

/** O detalhe, para o título (passar o mouse): de onde veio cada parte. */
export function tokensDetail(u: TokenUsage | undefined): string {
  if (!u) return "";
  const n = (x: number) => x.toLocaleString();
  return [
    t("Entrada nova: {n}", { n: n(u.input) }),
    t("Lida do cache: {n} (bem mais barata)", { n: n(u.cacheRead) }),
    t("Gravada no cache: {n}", { n: n(u.cacheWrite) }),
    t("Saída: {n}", { n: n(u.output) }),
    ...(u.models?.length ? [t("Modelos: {list}", { list: u.models.join(", ") })] : []),
  ].join("\n");
}
