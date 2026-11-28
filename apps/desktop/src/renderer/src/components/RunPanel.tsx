import { describeMetrics } from "@malha/engine/check-report";
import { ChevronDown, ChevronUp, FileText, MessagesSquare, RotateCw, Square } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { RunEvent } from "@malha/engine/types";
import { bridge } from "../lib/bridge";
import { t } from "../lib/i18n";
import { loadPref, savePref } from "../lib/prefs";
import { tokensDetail, tokensText } from "../lib/tokens";
import { isLoginError } from "../../../shared/claudeLogin";
import { ClaudeLoginButton } from "./ClaudeLogin";
import { permissionAction } from "../lib/permission";
import { resumeRun } from "../lib/commands";
import { canResume, eventList, relativizePaths } from "../lib/runview";
import { errorText } from "../lib/errors";
import { useChatMode } from "../lib/chatMode";
import { useRun, type RunUiStatus } from "../state/run";
import { useMerge } from "../state/merge";
import { useReview } from "../state/review";
import { useUi } from "../state/ui";

const STATUS_LABEL: Record<RunUiStatus, string> = {
  idle: t("Pronto"),
  running: t("Executando…"),
  completed: t("Concluído"),
  failed: t("Falhou"),
  cancelled: t("Cancelado"),
  interrupted: t("Interrompida"),
};

/** O que fazer antes de retomar, conforme o motivo da falha. */
const RESUME_HINT: Record<string, string> = {
  visit_limit: t("O limite de visitas por nó foi atingido. Aumente-o em Ajustes do pipeline (barra lateral) e retome."),
  budget_exceeded: t("O orçamento acabou. Aumente o limite em Ajustes do pipeline (barra lateral) e retome."),
  gate_rejected: t("Retomar pergunta de novo no gate."),
  review_rejected: t("A revisão ainda reprovou depois do máximo de voltas. Leia o último relatório: aumente as voltas na etapa do revisor e retome, ou peça o ajuste você mesmo."),
  no_edge: t("Nenhuma ligação casou com a saída. Ajuste as condições das ligações e retome a partir dessa etapa."),
  branch_failed: t("Todos os ramos paralelos falharam. Corrija o que for preciso no pipeline e retome: os ramos são refeitos nos mesmos worktrees."),
};

type Tone = "info" | "ok" | "err" | "warn" | "step" | "branch";

interface Line {
  tone: Tone;
  text: string;
  detail?: unknown;
}

const usd = (n: number) => t("US$ {value}", { value: n.toFixed(4) });

function describe(e: RunEvent, cwd: string | undefined, targets: Record<string, string>): Line | null {
  const branchName = (id: string) => targets[id] ?? id;
  switch (e.type) {
    case "run.started":
      return {
        tone: "info",
        text: e.workspace
          ? t("Execução iniciada em {cwd} (worktree {branch})", { cwd: e.cwd, branch: e.workspace.branch })
          : t("Execução iniciada em {cwd}", { cwd: e.cwd }),
      };
    case "run.resumed":
      return { tone: "warn", text: t("Retomada a partir de \"{node}\"", { node: e.fromNode }) };
    case "node.started":
      return { tone: "info", text: t("{node} · visita {n}", { node: e.nodeId, n: e.visit }) };
    case "node.input":
      return null;
    case "node.progress":
      return { tone: "step", text: `${e.kind === "tool" ? "⚙" : "…"} ${relativizePaths(e.text, cwd)}` };
    case "node.finished": {
      const ch = e.changes ? ` · ${t("{n} arquivo(s)", { n: e.changes.files.length })} +${e.changes.additions} −${e.changes.deletions}` : "";
      return {
        tone: "ok",
        text: `${t("{node} concluído em {secs}s", { node: e.nodeId, secs: (e.durationMs / 1000).toFixed(1) })}${e.costUsd ? ` · ${usd(e.costUsd)}` : ""}${e.usage ? ` · ${tokensText(e.usage)}` : ""}${ch}`,
        detail: e.output,
      };
    }
    case "node.failed":
      return { tone: "err", text: t("{node} falhou: {error}", { node: e.nodeId, error: e.error }) };
    case "gate.requested":
      return { tone: "warn", text: t("Aguardando aprovação em \"{node}\"", { node: e.nodeId }) };
    case "gate.decided":
      // A de um agente já aparece como linha dele ("Aprovado por você…")
      if (e.agent) return null;
      return e.approved
        ? { tone: "ok", text: e.comment ? t("Aprovado por você em \"{node}\": {comment}", { node: e.nodeId, comment: e.comment }) : t("Aprovado por você em \"{node}\"", { node: e.nodeId }) }
        : { tone: "err", text: e.comment ? t("Reprovado por você em \"{node}\": {comment}", { node: e.nodeId, comment: e.comment }) : t("Reprovado por você em \"{node}\"", { node: e.nodeId }) };
    case "permission.requested":
      return {
        tone: "warn",
        text: `🔒 ${t("{node} pediu para {action}: {detail}", { node: e.nodeId, action: permissionAction(e.tool), detail: relativizePaths(e.detail, cwd) })}`,
      };
    case "permission.resolved":
      return e.allowed
        ? { tone: "ok", text: t("permitido: {detail}", { detail: relativizePaths(e.detail, cwd) }) }
        : { tone: "err", text: t("negado: {detail}", { detail: relativizePaths(e.detail, cwd) }) };
    case "edge.taken":
      return { tone: "info", text: t("seguiu {from} → {to}", { from: e.from, to: e.to }) };
    case "note.delivered":
      return { tone: "info", text: t("recado para {node}: {text}", { node: e.nodeId, text: e.text }) };
    case "baseline.started":
      return { tone: "info", text: t("Medindo o projeto antes das mudanças ({checks}) para comparar depois…", { checks: e.checks.join(", ") }) };
    case "baseline.measured":
      return {
        tone: "info",
        text: t("Antes das mudanças: {results}", {
          results: e.results.map((r) => `${r.label} ${r.skipped ? t("pulado") : describeMetrics(r) || (r.ok ? t("passou") : t("falhou"))}`).join(" · "),
        }),
        detail: e.results,
      };
    case "fork.started": {
      const vars = { node: e.nodeId, n: e.branches.length, targets: e.branches.map((b) => b.to).join(", ") };
      return {
        tone: "branch",
        text: `⑂ ${
          e.isolated
            ? t("fork \"{node}\": {n} ramos em paralelo ({targets}), cada um num worktree próprio", vars)
            : t("fork \"{node}\": {n} ramos em paralelo ({targets}), na mesma pasta", vars)
        }`,
      };
    }
    case "branch.ended":
      return { tone: "branch", text: t("ramo \"{branch}\" terminou sem chegar ao join", { branch: branchName(e.branchId) }) };
    case "branch.failed":
      return { tone: "err", text: t("ramo \"{branch}\" falhou (os outros seguem): {message}", { branch: branchName(e.branchId), message: e.message }) };
    case "join.arrived":
      return { tone: "branch", text: t("ramo \"{branch}\" chegou ao join \"{node}\"", { branch: branchName(e.branchId), node: e.nodeId }) };
    case "join.released":
      return { tone: "branch", text: t("join \"{node}\" liberado: todos os ramos se resolveram", { node: e.nodeId }) };
    case "call.started":
      return {
        tone: "branch",
        text: `☎ ${t("{from} chamou {to}: “{request}”", { from: e.from, to: e.to, request: e.request.length > 160 ? `${e.request.slice(0, 160)}…` : e.request })}`,
      };
    case "call.finished":
      return {
        tone: e.ok ? "ok" : "err",
        text: e.ok ? t("{to} respondeu a {from}", { to: e.to, from: e.from }) : t("{to} não conseguiu atender {from}", { to: e.to, from: e.from }),
        detail: e.result,
      };
    case "workspace.integrated":
      return {
        tone: "ok",
        text: e.commit
          ? t("worktree integrado em \"{into}\" (commit {commit})", { into: e.into, commit: e.commit.slice(0, 7) })
          : t("worktree integrado em \"{into}\"", { into: e.into }),
      };
    case "workspace.discarded":
      return { tone: "warn", text: t("worktree \"{branch}\" descartado", { branch: e.branch }) };
    case "run.finished": {
      const label = e.status === "completed" ? t("Concluído") : e.status === "cancelled" ? t("Cancelado") : t("Falhou");
      const why = e.reason ? ` (${e.reason}${e.message ? `: ${e.message}` : ""})` : "";
      return {
        tone: e.status === "completed" ? "ok" : e.status === "cancelled" ? "warn" : "err",
        text: `${label}${why} · ${t("custo total {cost}", { cost: usd(e.costUsd) })}`,
      };
    }
  }
}

/** Worktree da run: abrir a pasta, integrar na sua branch ou descartar. */
function WorkspaceBar() {
  const workspace = useRun((s) => s.workspace);
  const state = useRun((s) => s.workspaceState);
  const status = useRun((s) => s.status);
  const runId = useRun((s) => s.runId);
  const notify = useUi((s) => s.notify);
  const [busy, setBusy] = useState(false);
  if (!workspace || !runId) return null;

  /** Recarrega a run do histórico para refletir o novo estado do worktree. */
  const refresh = async () => useRun.getState().openHistorical(await bridge.history.events(runId));

  const act = async (kind: "integrate" | "discard") => {
    const ok = window.confirm(
      kind === "integrate"
        ? t(
            "Mesclar a branch \"{branch}\" na branch atual de:\n{repo}\n\nO que os agentes fizeram passa a fazer parte do seu repositório. O worktree temporário será removido.",
            { branch: workspace.branch, repo: workspace.repo },
          )
        : t("Apagar o worktree e a branch \"{branch}\"?\n\nTudo o que os agentes fizeram nesta run e que não foi integrado será perdido.", { branch: workspace.branch }),
    );
    if (!ok) return;
    setBusy(true);
    try {
      const res = await bridge.workspace[kind](runId);
      notify({ kind: res.ok ? "info" : "error", text: res.message });
      if (res.ok) await refresh();
      else if (res.conflicts?.length && window.confirm(t("Deu conflito com a sua branch. Abrir o merge para resolver (bloco a bloco ou com um agente)?"))) {
        void useReview.getState().open({ kind: "run", runId });
        useUi.getState().setView("review");
        await useMerge.getState().start({ runId });
      }
    } catch (err) {
      notify({ kind: "error", text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const reveal = () =>
    void bridge.workspace.reveal(runId).catch((err: unknown) => notify({ kind: "error", text: errorText(err) }));

  const live = state === "active";
  return (
    <div className="workspace-bar" aria-label={t("Worktree da run")}>
      <span>
        ⑂ <code>{workspace.branch}</code>
      </span>
      <span className="muted" title={workspace.path}>
        {state === "integrated" ? t("integrado na sua branch") : state === "discarded" ? t("descartado") : t("isolado do seu repositório até você integrar")}
      </span>
      {live && (
        <div className="workspace-actions">
          <button
            disabled={busy || status === "running"}
            onClick={() => {
              void useReview.getState().open({ kind: "run", runId });
              useUi.getState().setView("review");
            }}
            title={t("Mostra o diff do que os agentes mudaram, trecho por trecho")}
          >
            {t("Revisar mudanças")}
          </button>
          <button disabled={busy || status === "running"} onClick={reveal}>
            {t("Abrir pasta")}
          </button>
          <button className="primary" disabled={busy || status === "running"} onClick={() => void act("integrate")} title={t("Mescla a branch da run na branch atual do repositório")}>
            {t("Integrar")}
          </button>
          <button className="danger" disabled={busy || status === "running"} onClick={() => void act("discard")}>
            {t("Descartar")}
          </button>
        </div>
      )}
    </div>
  );
}

/** A saída completa de uma linha: só vira texto quando alguém abre (JSON grande custa caro a cada evento). */
function LogDetail({ detail }: { detail: unknown }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{t("saída")}</summary>
      {open && <pre>{JSON.stringify(detail, null, 2)}</pre>}
    </details>
  );
}

/** Uma linha do registro. Memorizada: um evento novo desenha só a linha dele, não o registro inteiro. */
const LogRow = memo(function LogRow({ e, cwd, targets }: { e: RunEvent; cwd: string | undefined; targets: Record<string, string> }) {
  const line = describe(e, cwd, targets);
  if (!line) return null;
  return (
    <div className={`logline tone-${line.tone}`}>
      <span>{line.text}</span>
      {line.detail !== undefined && <LogDetail detail={line.detail} />}
    </div>
  );
});

/** Quantos eventos o registro desenha de cada vez (os mais recentes); os anteriores aparecem a pedido. */
const LOG_PAGE = 500;

export function RunPanel() {
  const status = useRun((s) => s.status);
  const log = useRun((s) => s.events);
  const targets = useRun((s) => s.targets);
  const cwd = useRun((s) => s.cwd);
  const runId = useRun((s) => s.runId);
  const summary = useRun((s) => s.summary);
  const costUsd = useRun((s) => s.costUsd);
  const usage = useRun((s) => s.usage);
  const resumable = useRun((s) => canResume(s));
  const cancel = useRun((s) => s.cancel);
  const clear = useRun((s) => s.clear);
  // Um pedido do chat que falhou se refaz mandando de novo pelo chat.
  const conversation = useChatMode() !== null;
  // Numa conversa o andamento já aparece no chat: o registro começa fechado (só a barra), e a escolha fica guardada.
  const [collapsed, setCollapsedState] = useState(() => conversation && loadPref("malha.runlog.chat", "closed") === "closed");
  const setCollapsed = (fn: (c: boolean) => boolean) =>
    setCollapsedState((c) => {
      const next = fn(c);
      if (conversation) savePref("malha.runlog.chat", next ? "closed" : "open");
      return next;
    });
  const [shown, setShown] = useState({ runId, count: LOG_PAGE });
  const endRef = useRef<HTMLDivElement>(null);
  // Outra run na tela: volta a mostrar só as mais recentes
  const limit = shown.runId === runId ? shown.count : LOG_PAGE;
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [log.size, collapsed]);

  // Falhou porque o login do Claude Code expirou: o botão de entrar de novo fica à mão
  const loginFailed = useMemo(
    () => status !== "running" && (isLoginError(summary) || eventList(log).some((e) => e.type === "node.failed" && isLoginError(e.error))),
    [status, summary, log],
  );

  if (status === "idle" && log.size === 0) return null;

  const reason = summary?.split(":")[0] ?? "";
  const events = eventList(log);
  const hidden = Math.max(0, events.length - limit);
  const hint = resumable ? RESUME_HINT[reason] : undefined;

  return (
    <section className={`runpanel${collapsed ? " collapsed" : ""}`} aria-label={t("Execução")}>
      <div className="runpanel-head">
        <span className={`chip chip-${status}`}>
          {status === "running" && <span className="live-dot" aria-hidden />}
          {STATUS_LABEL[status]}
        </span>
        <span className="runpanel-meta">
          {runId && (
            <span className="mono" title={runId}>
              {t("run {id}", { id: runId.slice(0, 8) })}
            </span>
          )}
          <span>{t("custo {cost}", { cost: usd(costUsd) })}</span>
          {usage && <span title={tokensDetail(usage)}>{tokensText(usage)}</span>}
        </span>
        <span className="spacer" />
        {loginFailed && <ClaudeLoginButton />}
        <button onClick={() => useUi.getState().setTranscript({ nodeId: null })} title={t("O que cada agente recebeu e respondeu, e o que pediram uns aos outros")}>
          <MessagesSquare size={14} aria-hidden /> {t("Conversa")}
        </button>
        <button onClick={() => useUi.getState().setReport(true)} title={t("O que mudou, o que cada etapa fez, antes × depois e pontos de atenção")}>
          <FileText size={14} aria-hidden /> {t("Relatório")}
        </button>
        {resumable && !conversation && (
          <button className="primary" onClick={() => void resumeRun()} title={t("Continua do ponto onde parou, reaproveitando o que já foi feito")}>
            <RotateCw size={14} aria-hidden /> {t("Retomar")}
          </button>
        )}
        {status === "running" && (
          <button className="danger" onClick={() => void cancel()} title={t("Interrompe a execução")}>
            <Square size={12} fill="currentColor" aria-hidden /> {t("Cancelar")}
          </button>
        )}
        {status !== "running" && (
          <button onClick={clear} title={t("Fecha este painel e limpa as cores das etapas")}>
            {t("Limpar")}
          </button>
        )}
        <button className="icon-btn" onClick={() => setCollapsed((c) => !c)} aria-expanded={!collapsed} title={collapsed ? t("Mostrar o registro") : t("Esconder o registro")}>
          {collapsed ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>
      </div>
      {!collapsed && <WorkspaceBar />}
      {hint && !collapsed && <p className="note runpanel-hint">{hint}</p>}
      {!collapsed && (
        <div className="runlog" role="log" aria-live="polite">
          {hidden > 0 && (
            <button className="runlog-more" onClick={() => setShown({ runId, count: limit + LOG_PAGE })}>
              {t("Mostrar anteriores ({n} ocultos)", { n: hidden })}
            </button>
          )}
          {events.slice(hidden).map((e) => (
            <LogRow key={e.seq} e={e} cwd={cwd} targets={targets} />
          ))}
          <div ref={endRef} />
        </div>
      )}
    </section>
  );
}
