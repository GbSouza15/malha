import { CircleAlert, FileText, Pause, Play, Trash2, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { inCurrentProject, useCurrentProject } from "../state/projects";
import type { Graph } from "@malha/graph-schema";
import { describeTrigger, graphFingerprint, shortDateTime, triggerProblem, DAY_NAMES, type TriggerSpec, type TriggerStatus } from "../../../shared/triggers";
import { bridge } from "../lib/bridge";
import { currentValidation } from "../lib/commands";
import { t } from "../lib/i18n";
import { useTriggers } from "../state/triggers";
import { useRun } from "../state/run";
import { useUi } from "../state/ui";

const LAST: Record<NonNullable<TriggerStatus["lastStatus"]>, string> = { running: t("rodando agora"), completed: t("concluída"), failed: t("falhou"), cancelled: t("cancelada") };

async function openRun(runId: string) {
  const run = useRun.getState();
  if (run.status === "running") return useUi.getState().notify({ kind: "info", text: t("Espere a execução em andamento terminar para abrir outro relatório.") });
  run.openHistorical(await bridge.history.events(runId));
  useUi.getState().setReport(true);
}

function CopyUrl({ url }: { url: string }) {
  const notify = useUi((s) => s.notify);
  return (
    <div className="trigger-url">
      <code title={url}>{url}</code>
      <button
        onClick={() => {
          void navigator.clipboard.writeText(url);
          notify({ kind: "info", text: t("Endereço copiado. Quem tiver este endereço pode disparar o pipeline: trate como uma senha.") });
        }}
      >
        {t("Copiar")}
      </button>
    </div>
  );
}

/** A situação de um gatilho e o que dá para fazer com ele. */
function TriggerActions({ t: tr }: { t: TriggerStatus }) {
  const { setEnabled, runNow, remove } = useTriggers.getState();
  return (
    <div className="row trigger-actions">
      <button onClick={() => void setEnabled(tr.id, !tr.enabled)}>
        {tr.enabled ? <Pause size={13} aria-hidden /> : <Play size={13} aria-hidden />} {tr.enabled ? t("Pausar") : t("Retomar")}
      </button>
      <button disabled={!tr.enabled || tr.lastStatus === "running"} onClick={() => void runNow(tr.id)} title={t("Dispara agora, sem esperar")}>
        <Zap size={13} aria-hidden /> {t("Rodar agora")}
      </button>
      {tr.lastRunId && (
        <button onClick={() => void openRun(tr.lastRunId!)}>
          <FileText size={13} aria-hidden /> {t("Última execução")}
        </button>
      )}
      <span className="spacer" />
      <button
        className="danger"
        onClick={() => {
          if (window.confirm(t("Desativar o gatilho \"{name}\"?\n\nO pipeline salvo não muda; ele só para de disparar sozinho.", { name: tr.name }))) void remove(tr.id);
        }}
      >
        <Trash2 size={13} aria-hidden /> {t("Desativar")}
      </button>
    </div>
  );
}

function TriggerFacts({ t: tr }: { t: TriggerStatus }) {
  return (
    <>
      <p className="trigger-facts">
        {tr.enabled ? (tr.nextRunAt ? t("Próxima: {when}", { when: shortDateTime(tr.nextRunAt) }) : t("Esperando o evento")) : t("Pausado")}
        {tr.lastRunAt
          ? tr.lastStatus
            ? t(" · Última: {when}, {status}", { when: shortDateTime(tr.lastRunAt), status: LAST[tr.lastStatus] })
            : t(" · Última: {when}", { when: shortDateTime(tr.lastRunAt) })
          : t(" · Ainda não disparou")}
      </p>
      {tr.lastError && (
        <p className="field-error trigger-error">
          <CircleAlert size={13} aria-hidden /> {tr.lastError}
        </p>
      )}
      {tr.webhookUrl && <CopyUrl url={tr.webhookUrl} />}
    </>
  );
}

/** Página com todos os gatilhos ativados, de qualquer pipeline. */
export function TriggersView() {
  useCurrentProject(); // redesenha ao trocar de projeto
  const list = useTriggers((s) => s.list).filter((tr) => inCurrentProject(tr.cwd));
  useEffect(() => void useTriggers.getState().load(), []);
  return (
    <main className="page" aria-label={t("Gatilhos")}>
      <div className="page-inner">
        <header className="page-head">
          <div>
            <h1>{t("Gatilhos")}</h1>
            <p className="muted">{t("Pipelines que rodam sozinhos. Só disparam com o Malha aberto; um horário que passar com ele fechado não roda atrasado.")}</p>
          </div>
        </header>
        {list.length === 0 ? (
          <section className="usage-card">
            <p className="muted">
              {t("Nenhum gatilho ativado. Em Pipelines, adicione uma etapa")} <strong>{t("Gatilho")}</strong>
              {t(", ligue à primeira etapa e clique em Ativar.")}
            </p>
          </section>
        ) : (
          list.map((tr) => (
            <section key={tr.id} className="usage-card">
              <header className="usage-card-head">
                <div>
                  <h3>{tr.name}</h3>
                  <span className="muted">
                    {tr.pipeline} · {tr.summary}
                  </span>
                </div>
                <span className={`chip${tr.lastStatus === "failed" ? " chip-failed" : tr.enabled ? " chip-completed" : ""}`}>{tr.enabled ? t("Ativo") : t("Pausado")}</span>
              </header>
              <TriggerFacts t={tr} />
              <TriggerActions t={tr} />
            </section>
          ))
        )}
      </div>
    </main>
  );
}

/** O que falta acontecer para o gatilho rodar bem sem ninguém olhando. */
function unattendedWarnings(graph: Graph | null): string[] {
  if (!graph) return [];
  const out: string[] = [];
  if (graph.nodes.some((n) => n.type === "agent" && n.permissionMode === "manual")) out.push(t("Há agente em “Me perguntar”: a execução fica parada até alguém responder."));
  if (graph.nodes.some((n) => n.type === "gate")) out.push(t("Há etapa de Aprovação: a execução fica parada até alguém aprovar."));
  if (graph.nodes.some((n) => n.type === "agent") && graph.limits.maxBudgetUsd === undefined) out.push(t("Sem teto de gasto: ele vai rodar sem ninguém olhando. Defina um em Ajustes do pipeline."));
  return out;
}

/** O bloco ativar/pausar dentro do painel de edição do gatilho. */
function TriggerControl({ spec }: { spec: TriggerSpec }) {
  const list = useTriggers((s) => s.list);
  const activate = useTriggers((s) => s.activate);
  const notify = useUi((s) => s.notify);
  const setProblems = useUi((s) => s.setProblems);
  const [busy, setBusy] = useState(false);

  const validation = currentValidation();
  const graph = validation.ok ? validation.graph : null;
  const status = graph ? list.find((tr) => tr.id === `${graph.id}:${spec.id}`) : undefined;
  const outdated = !!status && !!graph && status.fingerprint !== graphFingerprint(graph);
  // Os textos de `triggerProblem` são fixos: traduz na hora de mostrar.
  const problem = triggerProblem(spec);

  const turnOn = async () => {
    if (!validation.ok) {
      setProblems(true);
      const n = validation.issues.length;
      return notify({ kind: "error", text: n === 1 ? t("Corrija 1 problema do pipeline antes de ativar.") : t("Corrija {n} problemas do pipeline antes de ativar.", { n }) });
    }
    setBusy(true);
    const ok = await activate(validation.graph, spec.id);
    setBusy(false);
    if (ok) notify({ kind: "info", text: t("Gatilho ativado. Ele dispara enquanto o Malha estiver aberto.") });
  };

  return (
    <div className="trigger-box">
      {status ? (
        <>
          <strong>{status.enabled ? t("Ativo") : t("Pausado")}</strong>
          <TriggerFacts t={status} />
          {outdated && (
            <>
              <p className="note">{t("O pipeline mudou depois de ativar: o gatilho continua rodando a versão guardada.")}</p>
              <button className="primary" disabled={busy || !!problem} onClick={() => void turnOn()}>
                {t("Atualizar com o pipeline atual")}
              </button>
            </>
          )}
          <TriggerActions t={status} />
        </>
      ) : (
        <>
          <button className="primary" disabled={busy || !!problem} onClick={() => void turnOn()}>
            <Zap size={14} aria-hidden /> {t("Ativar gatilho")}
          </button>
          <span className={problem ? "field-error" : "field-hint"}>{problem ? t(problem) : t("Ele guarda uma cópia deste pipeline e dispara enquanto o Malha estiver aberto.")}</span>
        </>
      )}
      {unattendedWarnings(graph).map((w) => (
        <p key={w} className="note">
          {w}
        </p>
      ))}
    </div>
  );
}

/** Os campos do bloco Gatilho. */
export function TriggerFields({ spec, patch }: { spec: TriggerSpec; patch: (p: Record<string, unknown>) => void }) {
  const days = spec.days ?? [];
  return (
    <>
      <div className="field">
        <span className="field-label">{t("Quando dispara")}</span>
        <div className="segmented" role="radiogroup" aria-label={t("Quando dispara")} style={{ gridTemplateColumns: "repeat(3, 1fr)" }}>
          {(
            [
              ["schedule", t("Horário")],
              ["file", t("Arquivo muda")],
              ["webhook", "Webhook"],
            ] as const
          ).map(([kind, text]) => (
            <button key={kind} type="button" role="radio" aria-checked={spec.kind === kind} className={spec.kind === kind ? "on" : undefined} onClick={() => patch({ kind })}>
              {text}
            </button>
          ))}
        </div>
        <span className="field-hint">{describeTrigger(spec, t)}</span>
      </div>

      {spec.kind === "schedule" && (
        <>
          <label className="field">
            <span className="field-label">{t("Repetição")}</span>
            <select value={spec.scheduleMode} onChange={(e) => patch({ scheduleMode: e.target.value })}>
              <option value="daily">{t("Em dias e horário marcados")}</option>
              <option value="interval">{t("A cada tantos minutos")}</option>
            </select>
          </label>
          {spec.scheduleMode === "interval" ? (
            <label className="field">
              <span className="field-label">{t("A cada (minutos)")}</span>
              <input type="number" min={1} value={spec.everyMinutes ?? ""} placeholder="60" onChange={(e) => patch({ everyMinutes: e.target.value ? Math.max(1, Math.round(Number(e.target.value))) : undefined })} />
            </label>
          ) : (
            <>
              <label className="field">
                <span className="field-label">{t("Horário")}</span>
                <input type="time" value={spec.time ?? ""} onChange={(e) => patch({ time: e.target.value || undefined })} />
              </label>
              <div className="field">
                <span className="field-label">{t("Dias")}</span>
                <div className="trigger-days" role="group" aria-label={t("Dias da semana")}>
                  {DAY_NAMES.map((name, d) => (
                    <button key={d} type="button" aria-pressed={days.includes(d)} className={days.includes(d) ? "on" : undefined} onClick={() => patch({ days: days.includes(d) ? days.filter((x) => x !== d) : [...days, d] })}>
                      {t(name)}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
        </>
      )}

      {spec.kind === "file" && (
        <>
          <label className="field">
            <span className="field-label">{t("Quais arquivos")}</span>
            <input className="mono" value={spec.pattern ?? ""} onChange={(e) => patch({ pattern: e.target.value || undefined })} placeholder="*.ts, docs/**/*.md" spellCheck={false} />
            <span className="field-hint">{t("Vazio: qualquer arquivo. .git, node_modules e pastas de build nunca disparam, nem as mudanças da própria execução.")}</span>
          </label>
          <label className="field">
            <span className="field-label">{t("Só nesta subpasta (opcional)")}</span>
            <input className="mono" value={spec.watchPath ?? ""} onChange={(e) => patch({ watchPath: e.target.value || undefined })} placeholder="src" spellCheck={false} />
          </label>
        </>
      )}

      {spec.kind === "webhook" && (
        <p className="note">
          {t(
            "Ao ativar, você ganha um endereço secreto neste computador. Um POST nele dispara o pipeline, e o corpo chega ao agente como dados, nunca como ordens. Ele só atende neste computador: para receber de fora, é preciso um túnel.",
          )}
        </p>
      )}

      <label className="field">
        <span className="field-label">{t("Tarefa")}</span>
        <textarea rows={4} value={spec.task} onChange={(e) => patch({ task: e.target.value })} placeholder={t("O que as etapas devem fazer cada vez que ele disparar.")} />
      </label>
      <label className="field">
        <span className="field-label">{t("Pasta de trabalho")}</span>
        <div className="row">
          <input value={spec.cwd} onChange={(e) => patch({ cwd: e.target.value })} placeholder={t("C:\\projetos\\meu-app")} spellCheck={false} />
          <button
            type="button"
            onClick={async () => {
              const dir = await bridge.pickDirectory();
              if (dir) patch({ cwd: dir });
            }}
          >
            {t("Escolher…")}
          </button>
        </div>
      </label>
      <label className="check">
        <input type="checkbox" checked={spec.isolate} onChange={(e) => patch({ isolate: e.target.checked })} />
        <span>
          <strong>{t("Isolar cada disparo em um worktree git")}</strong>
          <span className="field-hint">{t("Cada disparo trabalha numa branch separada; você integra ou descarta depois, pelo Histórico.")}</span>
        </span>
      </label>
      <TriggerControl spec={spec} />
    </>
  );
}
