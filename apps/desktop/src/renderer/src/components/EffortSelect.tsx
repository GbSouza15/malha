import type { EffortLevel } from "../../../shared/api";
import { effortOptions, isEffort } from "../../../shared/effort";
import { t } from "../lib/i18n";
import { useModels } from "../state/models";
import { useUsage } from "../state/usage";

import { SelectValue } from "./controls";
export function effortLabel(e: EffortLevel): string {
  return { low: t("Baixo"), medium: t("Médio"), high: t("Alto"), xhigh: t("Muito alto"), max: t("Máximo") }[e];
}

/**
 * O que o modelo escolhido aceita. Sem modelo, vale o padrão (do Claude Code ou da conta do Codex).
 * `undefined`: não se sabe (todos os níveis); `[]`: o modelo não tem esforço.
 */
export function useEffortSupport(provider: "claude" | "codex", model: string | null | undefined): { supported?: EffortLevel[]; fallback?: EffortLevel } {
  const claude = useModels((s) => s.list);
  const codex = useUsage((s) => s.plans?.codex.models);
  if (provider === "codex") {
    const m = model ? codex?.find((x) => x.id === model) : (codex?.find((x) => x.isDefault) ?? codex?.[0]);
    return { ...(m?.efforts ? { supported: m.efforts } : {}), ...(m?.defaultEffort ? { fallback: m.defaultEffort } : {}) };
  }
  const supported = model ? claude?.models.find((x) => x.value === model)?.efforts : claude?.defaultEfforts;
  return supported ? { supported } : {};
}

/** O nível de esforço do modelo. Some quando o modelo não tem esforço (e nada foi escolhido). */
export function EffortSelect({
  value,
  onChange,
  provider,
  model,
  emptyLabel,
  className,
  compact = false,
}: {
  value: EffortLevel | undefined;
  onChange(value: EffortLevel | undefined): void;
  provider: "claude" | "codex";
  /** O modelo que vai rodar (vazio: o padrão). */
  model: string | null | undefined;
  emptyLabel: string;
  className?: string;
  /** No bloco do canvas não há espaço para o aviso: só some. */
  compact?: boolean;
}) {
  const { supported, fallback } = useEffortSupport(provider, model);
  const options = effortOptions(supported, value);
  if (options.length === 0) return compact ? null : <span className="field-hint">{t("Este modelo não tem nível de esforço.")}</span>;
  const unsupported = value && supported && !supported.includes(value);
  return (
    <select
      className={className}
      value={value ?? ""}
      onChange={(e) => onChange(isEffort(e.target.value) ? e.target.value : undefined)}
      aria-label={t("Esforço")}
      title={
        unsupported
          ? t("Este modelo não tem esse nível: ele usa o mais perto que tiver.")
          : t("Quanto o modelo pensa antes de agir. Mais alto acerta mais em tarefas difíceis, mas gasta mais tokens e demora mais.")
      }
    >
      <SelectValue />
      <option value="">
        {/* No bloco não cabe "Esforço padrão (Médio)": fica só o nível que vai valer */}
        {compact && fallback ? t("Esforço {level}", { level: effortLabel(fallback).toLowerCase() }) : emptyLabel}
        {!compact && fallback ? ` (${effortLabel(fallback)})` : ""}
      </option>
      {options.map((e) => (
        <option key={e} value={e}>
          {effortLabel(e)}
          {supported && !supported.includes(e) ? ` ${t("(não serve para este modelo)")}` : ""}
        </option>
      ))}
    </select>
  );
}
