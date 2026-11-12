import { useCallback, useEffect, useState } from "react";
import type { CloudGraphMeta } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { intlLocale, t } from "../lib/i18n";
import { openFromCloud, saveToCloud } from "../lib/commands";
import { useEditor } from "../state/editor";
import { useUi } from "../state/ui";

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(intlLocale(), { dateStyle: "short", timeStyle: "short" });
};

/** Pipelines guardados na conta: abrir, apagar e salvar o que está no editor. */
export function CloudDialog() {
  const open = useUi((s) => s.cloudOpen);
  const setOpen = useUi((s) => s.setCloud);
  const notify = useUi((s) => s.notify);
  const link = useEditor((s) => s.cloud);
  const [graphs, setGraphs] = useState<CloudGraphMeta[] | null>(null);
  const [quota, setQuota] = useState<{ used: number; max: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    const res = await bridge.cloud.list();
    if (res.ok) {
      setGraphs(res.graphs);
      setQuota(res.quota);
    } else {
      setGraphs([]);
      setError(res.message);
    }
  }, []);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  if (!open) return null;

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    act(async () => {
      await saveToCloud();
      await load();
    });

  const openOne = (g: CloudGraphMeta) =>
    act(async () => {
      if (await openFromCloud(g.id)) setOpen(false);
    });

  const remove = (g: CloudGraphMeta) =>
    act(async () => {
      if (!window.confirm(t("Apagar \"{name}\" da nuvem? Isso não pode ser desfeito.", { name: g.name }))) return;
      const res = await bridge.cloud.remove(g.id);
      if (!res.ok) notify({ kind: "error", text: res.message });
      else {
        // O documento aberto deixa de estar ligado a algo que não existe mais.
        if (link?.id === g.id) useEditor.setState({ cloud: null });
        notify({ kind: "info", text: t("\"{name}\" apagado da nuvem.", { name: g.name }) });
      }
      await load();
    });

  const full = quota !== null && quota.used >= quota.max && !link;

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="modal modal-wide" role="dialog" aria-modal="true" aria-label={t("Nuvem")}>
        <h2>{t("Pipelines na nuvem")}</h2>
        {quota && (
          <p className="muted">
            {quota.max === 1
              ? t("{used} de 1 pipeline usados no seu plano.", { used: quota.used })
              : t("{used} de {max} pipelines usados no seu plano.", { used: quota.used, max: quota.max })}
          </p>
        )}
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}

        {graphs === null ? (
          <p className="muted">{t("Carregando…")}</p>
        ) : graphs.length === 0 && !error ? (
          <p className="muted">{t("Nada guardado ainda. Use \"Salvar o pipeline atual\" abaixo.")}</p>
        ) : (
          <div className="history" role="table" aria-label={t("Pipelines na nuvem")}>
            {graphs.map((g) => (
              <div key={g.id} className="history-row" role="row" data-cloud-id={g.id}>
                <div className="history-main">
                  <div>
                    <strong>{g.name}</strong> {link?.id === g.id && <span className="chip chip-running">{t("aberto no editor")}</span>}
                  </div>
                  <div className="muted">
                    {t("versão {version} · {when}", { version: g.version, when: when(g.updatedAt) })}
                  </div>
                </div>
                <div className="history-actions">
                  <button disabled={busy} onClick={() => void openOne(g)}>
                    {t("Abrir")}
                  </button>
                  <button className="danger" disabled={busy} onClick={() => void remove(g)}>
                    {t("Apagar")}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="modal-actions">
          <button className="primary" disabled={busy || full} onClick={() => void save()} title={full ? t("Limite do plano atingido: apague um pipeline ou mude de plano") : undefined}>
            {link ? t("Salvar alterações na nuvem") : t("Salvar o pipeline atual na nuvem")}
          </button>
          <button onClick={() => void load()} disabled={busy}>
            {t("Atualizar")}
          </button>
          <button onClick={() => setOpen(false)}>{t("Fechar")}</button>
        </div>
      </div>
    </div>
  );
}
