import { RotateCw } from "lucide-react";
import { useEffect } from "react";
import { t } from "../lib/i18n";
import { useModels } from "../state/models";

import { SelectValue } from "./controls";
/**
 * Escolha de modelo a partir do que a fonte de IA oferece (o Claude Code instalado ou a conta da API key).
 * Vazio = "padrão" (`emptyLabel`). Um valor que não está na lista continua aparecendo, para não sumir em silêncio.
 */
export function ModelSelect({
  value,
  onChange,
  emptyLabel,
  showDefaultName = false,
}: {
  value: string;
  onChange: (value: string) => void;
  emptyLabel: string;
  /** Mostra qual modelo o "padrão" é (só faz sentido onde o padrão é o do Claude Code). */
  showDefaultName?: boolean;
}) {
  const list = useModels((s) => s.list);
  const loading = useModels((s) => s.loading);
  const load = useModels((s) => s.load);

  useEffect(() => {
    if (!list) void load();
  }, [list, load]);

  const models = list?.models ?? [];
  // Apelidos (opus, sonnet…) acompanham a versão mais nova; nomes completos ficam fixos numa versão.
  const latest = models.filter((m) => !m.value.startsWith("claude-"));
  const pinned = models.filter((m) => m.value.startsWith("claude-"));
  const known = models.some((m) => m.value === value);
  const defaultName = showDefaultName && list?.defaultName ? ` (${list.defaultName})` : "";

  return (
    <div className="model-select">
      <div className="row">
        <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={t("Modelo")}>
          <SelectValue />
          <option value="">
            {emptyLabel}
            {defaultName}
          </option>
          {value && !known && <option value={value}>{t("{model} (fora da lista)", { model: value })}</option>}
          {latest.length > 0 && (
            <optgroup label={t("Sempre a versão mais nova")}>
              {latest.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.name} — {m.description}
                </option>
              ))}
            </optgroup>
          )}
          {pinned.length > 0 && (
            <optgroup label={t("Versão fixa")}>
              {pinned.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.name} — {m.description}
                </option>
              ))}
            </optgroup>
          )}
        </select>
        <button
          type="button"
          className="icon-btn"
          onClick={() => void load(true)}
          disabled={loading}
          title={t("Consultar de novo os modelos disponíveis")}
          aria-label={t("Atualizar a lista de modelos")}
        >
          <RotateCw size={14} className={loading ? "spinning" : undefined} />
        </button>
      </div>
      {list && (
        <span className="field-hint">
          {list.source === "claude-code"
            ? t("Lista do Claude Code instalado neste computador.")
            : list.source === "api"
              ? t("Lista da sua conta da Anthropic.")
              : list.note}
        </span>
      )}
    </div>
  );
}
