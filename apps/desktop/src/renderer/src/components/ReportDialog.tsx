import { CircleAlert, CircleCheck, CircleX, Copy, Info, TriangleAlert, X } from "lucide-react";
import { Markdown } from "./Markdown";
import { useEffect, useMemo } from "react";
import { t } from "../lib/i18n";
import { tokensDetail, tokensText } from "../lib/tokens";
import { buildReport, comparisonText, formatDuration, reportMarkdown, reviewHeadline, type RiskLevel } from "../lib/report";
import { eventList } from "../lib/runview";
import { useEditor } from "../state/editor";
import { useRun } from "../state/run";
import { useUi } from "../state/ui";

const RISK_ICON: Record<RiskLevel, typeof Info> = { high: CircleAlert, medium: TriangleAlert, info: Info };

const STATUS: Record<string, string> = {
  running: t("Em andamento"),
  completed: t("Concluída"),
  failed: t("Falhou"),
  cancelled: t("Cancelada"),
  interrupted: t("Interrompida"),
};

/** Relatório da execução: para decidir sem ler o código linha a linha. */
export function ReportDialog() {
  const open = useUi((s) => s.reportOpen);
  const setOpen = useUi((s) => s.setReport);
  const notify = useUi((s) => s.notify);
  const log = useRun((s) => s.events);
  const nodes = useEditor((s) => s.nodes);
  const reportLabels = useUi((s) => s.reportLabels);

  const report = useMemo(() => {
    if (!open) return null;
    const labels = reportLabels
      ? Object.fromEntries(Object.entries(reportLabels).map(([id, label]) => [id, { label, type: id === "chat" ? "chat" : "agent" }]))
      : Object.fromEntries(nodes.map((n) => [n.id, { label: n.data.spec.label || n.id, type: n.data.spec.type }]));
    return buildReport(eventList(log), labels);
  }, [open, log, nodes, reportLabels]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  if (!open || !report) return null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(reportMarkdown(report));
      notify({ kind: "info", text: t("Relatório copiado em Markdown: dá para colar num PR ou numa issue.") });
    } catch {
      notify({ kind: "error", text: t("Não foi possível copiar o relatório.") });
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="modal modal-report" role="dialog" aria-modal="true" aria-label={t("Relatório da execução")}>
        <div className="report-head">
          <h2>{t("Relatório da execução")}</h2>
          <span className="spacer" />
          <button onClick={() => void copy()} title={t("Copia o relatório em Markdown")}>
            <Copy size={14} aria-hidden /> {t("Copiar")}
          </button>
          <button className="icon-btn" onClick={() => setOpen(false)} aria-label={t("Fechar")} title={t("Fechar (Esc)")}>
            <X size={16} />
          </button>
        </div>

        <p className="report-task">{report.task}</p>
        <div className="report-stats">
          <span className={`chip chip-${report.status}`}>{STATUS[report.status]}</span>
          <span>{formatDuration(report.durationMs)}</span>
          <span>{t("US$ {v}", { v: report.costUsd.toFixed(4) })}</span>
          {report.usage && <span title={tokensDetail(report.usage)}>{tokensText(report.usage)}</span>}
          <span>
            {t("{n} arquivo(s)", { n: report.files.length })} <span className="add">+{report.additions}</span> <span className="del">−{report.deletions}</span>
          </span>
          {report.branch && <span className="mono">{report.branch}</span>}
        </div>
        {report.reason && <p className="note">{report.reason}</p>}

        {report.review && (
          <section className={`report-review ${report.review.approved ? "is-ok" : "is-bad"}`}>
            <h3>
              {report.review.approved ? <CircleCheck size={16} aria-hidden /> : <CircleX size={16} aria-hidden />} {reviewHeadline(report.review)}
            </h3>
            <Markdown text={report.review.report} />
            {!report.review.approved && report.review.fixes && (
              <>
                <h4>{t("O que voltou para corrigir")}</h4>
                <Markdown text={report.review.fixes} />
              </>
            )}
          </section>
        )}

        <section>
          <h3>{t("Pontos de atenção")}</h3>
          {report.risks.length === 0 ? (
            <p className="muted">{t("Nada que chame atenção.")}</p>
          ) : (
            <ul className="report-risks">
              {report.risks.map((k, i) => {
                const Icon = RISK_ICON[k.level];
                return (
                  <li key={i} className={`risk-${k.level}`}>
                    <Icon size={15} aria-hidden /> <span>{k.text}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {report.checks.map((c) => (
          <section key={c.nodeId}>
            <h3>
              {c.label} <span className={`chip ${c.passou ? "chip-completed" : "chip-failed"}`}>{c.passou ? t("passou") : t("reprovou")}</span>
            </h3>
            <table className="report-table">
              <thead>
                <tr>
                  <th>{t("Verificação")}</th>
                  <th>{t("Antes")}</th>
                  <th>{t("Depois")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {c.rows.map((r) => (
                  <tr key={r.name} className={`cmp-${r.comparison}`}>
                    <td>{r.name}</td>
                    <td>{r.skipped ? t("pulado") : (r.before ?? "—")}</td>
                    <td>{r.skipped ?? r.after}</td>
                    <td className="cmp">{comparisonText(r.comparison)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {c.problems.length > 0 && (
              <details>
                <summary>{t("{n} problema(s) enviados ao agente", { n: c.problems.length })}</summary>
                <pre className="report-pre">{c.problems.join("\n")}</pre>
              </details>
            )}
          </section>
        ))}

        {report.files.length > 0 && (
          <section>
            <h3>{t("Arquivos alterados")}</h3>
            <ul className="report-files">
              {report.files.map((f) => (
                <li key={f.path}>
                  <span className="mono">{f.path}</span>
                  <span className="add">+{f.additions}</span>
                  <span className="del">−{f.deletions}</span>
                  <span className="muted">{f.by.join(", ")}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {report.calls.length > 0 && (
          <section>
            <h3>{t("Chamadas entre agentes")}</h3>
            <ul className="report-calls">
              {report.calls.map((c, i) => (
                <li key={i} className={c.ok === false ? "is-failed" : undefined}>
                  <strong>
                    {c.from} → {c.to}
                  </strong>
                  {c.ok === false ? <span className="field-error"> ({t("falhou")})</span> : null}
                  <span className="muted"> {c.request}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section>
          <h3>{t("O que cada etapa fez")}</h3>
          {report.steps.map((s) => (
            <details key={s.nodeId} className="report-step" open={report.steps.length <= 3}>
              <summary>
                <strong>{s.label}</strong>
                <span className="muted">
                  {s.visits > 1 ? ` · ${t("{n} vezes", { n: s.visits })}` : ""}
                  {s.durationMs ? ` · ${formatDuration(s.durationMs)}` : ""}
                  {s.costUsd ? ` · ${t("US$ {v}", { v: s.costUsd.toFixed(4) })}` : ""}
                  {s.usage && <span title={tokensDetail(s.usage)}>{` · ${tokensText(s.usage)}`}</span>}
                </span>
              </summary>
              {s.failed && <p className="field-error">{t("Falhou: {error}", { error: s.failed })}</p>}
              {s.summary && <pre className="report-pre">{s.summary}</pre>}
            </details>
          ))}
        </section>
      </div>
    </div>
  );
}
