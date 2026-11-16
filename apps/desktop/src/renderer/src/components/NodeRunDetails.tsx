import { useMemo } from "react";
import { t } from "../lib/i18n";
import { buildTimeline, relativizePaths, runCwd, type VisitInfo } from "../lib/runview";
import { useRun } from "../state/run";
import { ChangesView } from "./ChangesView";
import { FileList } from "./Files";
import { Markdown } from "./Markdown";
import { CopyButton } from "./Transcript";
import { outputText } from "../lib/transcript";
import { tokensDetail, tokensText } from "../lib/tokens";

const STATE_LABEL: Record<VisitInfo["state"], string> = {
  running: t("executando…"),
  ok: t("concluída"),
  failed: t("falhou"),
  interrupted: t("interrompida"),
};

/** Visitas de um nó na run mostrada no painel (ao vivo ou do histórico). */
export function useNodeVisits(nodeId: string): VisitInfo[] {
  const events = useRun((s) => s.events);
  const running = useRun((s) => s.status === "running");
  const timeline = useMemo(() => buildTimeline(events, running), [events, running]);
  return timeline[nodeId] ?? [];
}

function Visit({ v, defaultOpen, cwd }: { v: VisitInfo; defaultOpen: boolean; cwd: string | undefined }) {
  const secs = v.durationMs !== undefined ? ` · ${(v.durationMs / 1000).toFixed(1)}s` : "";
  const cost = v.costUsd ? ` · ${t("US$ {value}", { value: v.costUsd.toFixed(4) })}` : "";
  return (
    <details className={`visit visit-${v.state}`} open={defaultOpen}>
      <summary>
        <span className="visit-title">{t("Visita {n}", { n: v.visit })}</span>
        <span className="visit-state">{STATE_LABEL[v.state]}</span>
        <span className="muted">
          {secs}
          {cost}
          {v.usage && <span title={tokensDetail(v.usage)}> · {tokensText(v.usage)}</span>}
        </span>
        {v.changes && (
          <span className="filediff-stat">
            {" "}
            <span className="add">+{v.changes.additions}</span> <span className="del">−{v.changes.deletions}</span>
          </span>
        )}
      </summary>

      {v.input !== undefined && (
        <details className="visit-io">
          <summary>{t("Entrada (o pedido completo)")}</summary>
          <div className="visit-io-body">
            <div className="tx-actions">
              <CopyButton text={v.input} label={t("Copiar a entrada")} />
            </div>
            <Markdown text={v.input} />
            <FileList files={v.attachments ?? []} />
          </div>
        </details>
      )}

      {v.progress.length > 0 && (
        <ol className="steps" aria-label={t("Passos do agente")}>
          {v.progress.map((p, i) => (
            <li key={i} className={`step step-${p.kind}`}>
              <span className="step-icon" aria-hidden>
                {p.kind === "tool" ? "⚙" : "…"}
              </span>
              <span>{relativizePaths(p.text, cwd)}</span>
            </li>
          ))}
        </ol>
      )}

      {v.error && <p className="field-error">{v.error}</p>}

      {v.changes && <ChangesView changes={v.changes} />}

      {v.output !== undefined && v.input !== undefined && (
        <div className="visit-io is-output">
          <div className="visit-io-title">
            <span>{t("Resposta")}</span>
            <CopyButton text={outputText(v.output)} label={t("Copiar a resposta")} />
          </div>
          <Markdown text={outputText(v.output) || t("Sem texto na resposta.")} />
          <FileList files={v.files ?? []} />
        </div>
      )}

      {v.output !== undefined && (
        <details className="last-output">
          <summary>{v.input !== undefined ? t("Resposta como dado (o que as ligações avaliam)") : t("Saída")}</summary>
          <pre>{JSON.stringify(v.output, null, 2)}</pre>
        </details>
      )}
    </details>
  );
}

export function NodeRunDetails({ nodeId }: { nodeId: string }) {
  const visits = useNodeVisits(nodeId);
  const cwd = runCwd(useRun((s) => s.events));
  if (visits.length === 0) return <p className="note">{t("Este nó ainda não executou na run mostrada.")}</p>;
  return (
    <div className="inspector-body">
      <h2>{t("Execução")}</h2>
      {visits.map((v, i) => (
        <Visit key={`${v.visit}-${i}`} v={v} defaultOpen={i === visits.length - 1} cwd={cwd} />
      ))}
    </div>
  );
}
