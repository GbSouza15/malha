import { useCallback, useEffect, useState } from "react";
import type { RunSummary } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { resumeRun } from "../lib/commands";
import { intlLocale, t } from "../lib/i18n";
import { useEditor } from "../state/editor";
import { useRun } from "../state/run";
import { useUi } from "../state/ui";

const STATUS_LABEL: Record<RunSummary["status"], string> = {
  running: t("executando"),
  completed: t("concluída"),
  failed: t("falhou"),
  cancelled: t("cancelada"),
  interrupted: t("interrompida"),
};

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(intlLocale(), { dateStyle: "short", timeStyle: "short" });
};

export function HistoryDialog() {
  const open = useUi((s) => s.historyOpen);
  const setOpen = useUi((s) => s.setHistory);
  const notify = useUi((s) => s.notify);
  const running = useRun((s) => s.status === "running");
  const graphId = useEditor((s) => s.meta.id);
  const [runs, setRuns] = useState<RunSummary[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRuns(await bridge.history.list());
    } catch (err) {
      notify({ kind: "error", text: t("Não foi possível ler o histórico: {error}", { error: err instanceof Error ? err.message : String(err) }) });
      setRuns([]);
    }
  }, [notify]);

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

  const show = async (run: RunSummary): Promise<boolean> => {
    setBusy(run.id);
    try {
      useRun.getState().openHistorical(await bridge.history.events(run.id));
      return true;
    } catch (err) {
      notify({ kind: "error", text: t("Não foi possível abrir a run: {error}", { error: err instanceof Error ? err.message : String(err) }) });
      return false;
    } finally {
      setBusy(null);
    }
  };

  const view = async (run: RunSummary) => {
    if (await show(run)) setOpen(false);
  };

  const resume = async (run: RunSummary) => {
    if (await show(run)) {
      setOpen(false);
      await resumeRun();
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="modal modal-wide" role="dialog" aria-modal="true" aria-label={t("Histórico de execuções")}>
        <h2>{t("Histórico de execuções")}</h2>
        {running && <p className="note">{t("Há uma execução em andamento: aguarde terminar ou cancele para abrir outra.")}</p>}
        {runs === null ? (
          <p className="muted">{t("Carregando…")}</p>
        ) : runs.length === 0 ? (
          <p className="muted">{t("Nenhuma execução registrada ainda.")}</p>
        ) : (
          <div className="history" role="table" aria-label={t("Execuções")}>
            {runs.map((r) => {
              const resumable = r.status === "failed" || r.status === "cancelled" || r.status === "interrupted";
              const sameGraph = r.graphId === graphId;
              return (
                <div key={r.id} className="history-row" role="row">
                  <div className="history-main">
                    <div>
                      <span className={`chip chip-${r.status}`}>{STATUS_LABEL[r.status]}</span>{" "}
                      <strong>{r.graphId}</strong> <span className="muted">· {when(r.startedAt)} · {t("US$ {v}", { v: r.costUsd.toFixed(4) })}</span>
                    </div>
                    <div className="history-task" title={r.task}>
                      {r.task}
                    </div>
                    {r.reason && <div className="muted">{r.reason}{r.message ? `: ${r.message}` : ""}</div>}
                  </div>
                  <div className="history-actions">
                    <button disabled={running || busy === r.id} onClick={() => void view(r)}>
                      {t("Ver")}
                    </button>
                    {resumable && (
                      <button
                        className="primary"
                        disabled={running || busy === r.id || !sameGraph}
                        title={sameGraph ? t("Continua do ponto onde parou, usando o pipeline aberto no editor") : t('Abra o pipeline "{id}" no editor para retomar', { id: r.graphId })}
                        onClick={() => void resume(r)}
                      >
                        ↻ {t("Retomar")}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <div className="modal-actions">
          <button onClick={() => void load()}>{t("Atualizar")}</button>
          <button onClick={() => setOpen(false)}>{t("Fechar")}</button>
        </div>
      </div>
    </div>
  );
}
