import type { CheckOutput } from "@malha/engine/check-report";
import type { CheckResult, Comparison, RunEvent, TokenUsage } from "@malha/engine/types";
import { addUsage } from "@malha/engine/usage";
import { isReviewOutput } from "@malha/engine/review-loop";
import { t } from "./i18n";
import { tokensText } from "./tokens";
import { relativizePaths, runCwd } from "./runview";

// Relatório de uma execução: o que mudou, o que cada etapa fez, o quadro de verificações (antes × depois)
// e os pontos de atenção. Serve para decidir sem ler o código linha a linha. Sai dos eventos gravados,
// então vale para uma run ao vivo ou reaberta do histórico.

export interface ReportFile {
  path: string;
  additions: number;
  deletions: number;
  /** Etapas que mexeram no arquivo. */
  by: string[];
}

export interface ReportStep {
  nodeId: string;
  label: string;
  type: string;
  visits: number;
  costUsd: number;
  usage?: TokenUsage;
  durationMs: number;
  /** O que a etapa disse ou entregou por último (texto do agente, resultado da verificação…). */
  summary: string;
  failed?: string;
}

export interface ReportCheckRow {
  name: string;
  before?: string;
  after: string;
  comparison: Comparison;
  ok: boolean;
  skipped?: string;
}

export type RiskLevel = "high" | "medium" | "info";

export interface ReportRisk {
  level: RiskLevel;
  text: string;
}

export interface RunReport {
  task: string;
  cwd?: string;
  status: "running" | "completed" | "failed" | "cancelled" | "interrupted";
  reason?: string;
  costUsd: number;
  /** Tokens somados das etapas que informam. */
  usage?: TokenUsage;
  durationMs: number;
  startedAt?: string;
  branch?: string;
  files: ReportFile[];
  additions: number;
  deletions: number;
  steps: ReportStep[];
  /** Última verificação de cada etapa Verificação, por etapa. */
  checks: Array<{ nodeId: string; label: string; passou: boolean; rows: ReportCheckRow[]; problems: string[] }>;
  /** Chamadas entre agentes (ligações "pode chamar"), na ordem. */
  calls: Array<{ from: string; to: string; request: string; ok?: boolean }>;
  risks: ReportRisk[];
  /** A última revisão com volta da linha principal: o veredito, quantas voltas e o relatório inteiro. */
  review?: ReportReview;
}

export interface ReportReview {
  nodeId: string;
  label: string;
  approved: boolean;
  /** Vezes que o trabalho voltou para correção. */
  rounds: number;
  report: string;
  fixes: string;
}

/** Arquivos que merecem atenção mesmo quando a mudança é pequena. */
const SENSITIVE: Array<{ re: RegExp; why: string }> = [
  { re: /(?:^|\/)(?:package\.json|requirements[^/]*\.txt|pyproject\.toml|go\.mod|Cargo\.toml|Gemfile)$/i, why: t("mudou as dependências") },
  { re: /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|poetry\.lock|go\.sum|Cargo\.lock)$/i, why: t("mudou o lockfile") },
  { re: /(?:^|\/)\.env(?:\.|$)/i, why: t("mexeu num arquivo de ambiente (.env)") },
  { re: /(?:^|\/)\.github\/workflows\/|(?:^|\/)\.gitlab-ci\.yml$|(?:^|\/)azure-pipelines\.yml$/i, why: t("mudou a esteira de CI") },
  { re: /(?:^|\/)Dockerfile|(?:^|\/)(?:docker-)?compose[^/]*\.ya?ml$|\.tf$/i, why: t("mudou a infraestrutura") },
  { re: /(?:^|\/)migrations?\//i, why: t("criou ou mudou migração de banco") },
  { re: /(?:^|\/)(?:auth|security|permissions?)[^/]*\.\w+$/i, why: t("mexeu em código de autenticação/segurança") },
];

const BIG_CHANGE_LINES = 500;

const short = (s: string, max = 600) => (s.length > max ? `${s.slice(0, max)}…` : s);

function outputSummary(output: unknown): string {
  if (output === undefined || output === null) return "";
  if (typeof output === "string") return output;
  const o = output as Record<string, unknown>;
  if (typeof o.text === "string") return o.text;
  if (typeof o.resumo === "string") return o.resumo;
  // Revisão com volta: o relatório inteiro fica na seção da revisão; aqui, o veredito e o que voltou.
  if (isReviewOutput(o)) return o.aprovado ? t("aprovou") : `${t("reprovou; voltou para corrigir:")}\n${o.correcoes.trim()}`;
  if ("approved" in o) return `${o.approved ? t("aprovado") : t("reprovado")}${o.comment ? `: ${String(o.comment)}` : ""}`;
  if ("exitCode" in o) return `${o.ok ? t("terminou sem erro") : t("falhou (código {code})", { code: String(o.exitCode) })}${typeof o.stdout === "string" && o.stdout.trim() ? `\n${o.stdout.trim()}` : ""}`;
  return JSON.stringify(output, null, 2);
}

const metricText = (m: Record<string, unknown> | undefined, fallback: string) => {
  if (!m) return fallback;
  const parts: string[] = [];
  const n = (k: string) => (typeof m[k] === "number" ? (m[k] as number) : undefined);
  if (n("passed") !== undefined) parts.push(t("{n} passando", { n: n("passed")! }));
  if (n("failed") !== undefined) parts.push(t("{n} falhando", { n: n("failed")! }));
  const count = (k: string, text: (x: number) => string) => n(k) !== undefined && parts.push(text(n(k)!));
  count("errors", (x) => (x === 1 ? t("{n} erro", { n: x }) : t("{n} erros", { n: x })));
  count("warnings", (x) => (x === 1 ? t("{n} aviso", { n: x }) : t("{n} avisos", { n: x })));
  count("vulnerabilities", (x) => (x === 1 ? t("{n} vulnerabilidade", { n: x }) : t("{n} vulnerabilidades", { n: x })));
  count("findings", (x) => (x === 0 ? t("nada encontrado") : x === 1 ? t("{n} achado", { n: x }) : t("{n} achados", { n: x })));
  if (n("value") !== undefined) parts.push(`${Math.round(n("value")! * 100) / 100}${m.unit ? ` ${String(m.unit)}` : ""}`);
  if (n("status") !== undefined) parts.push(`HTTP ${n("status")}`);
  if (n("latencyMs") !== undefined) parts.push(`${Math.round(n("latencyMs")!)} ms`);
  return parts.join(", ") || fallback;
};

export function buildReport(events: readonly RunEvent[], labels: Record<string, { label: string; type: string }>): RunReport {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  const cwd = runCwd(sorted);
  const rel = (s: string) => relativizePaths(s, cwd);
  const started = sorted.find((e) => e.type === "run.started");
  const finished = sorted.findLast((e) => e.type === "run.finished");
  const label = (id: string) => labels[id]?.label || id;

  const files = new Map<string, ReportFile>();
  const steps = new Map<string, ReportStep>();
  const calls = new Map<string, RunReport["calls"][number]>();
  const checks = new Map<string, RunReport["checks"][number]>();
  const risks: ReportRisk[] = [];
  let baseline: CheckResult[] = [];
  let review: ReportReview | undefined;
  const rejects = new Map<string, number>();

  const step = (id: string) => {
    let s = steps.get(id);
    if (!s) {
      s = { nodeId: id, label: label(id), type: labels[id]?.type ?? "?", visits: 0, costUsd: 0, durationMs: 0, summary: "" };
      steps.set(id, s);
    }
    return s;
  };

  for (const e of sorted) {
    switch (e.type) {
      case "baseline.measured":
        baseline = e.results;
        break;
      case "call.started":
        calls.set(e.callId, { from: label(e.from), to: label(e.to), request: short(rel(e.request)) });
        break;
      case "call.finished": {
        const c = calls.get(e.callId);
        if (c) c.ok = e.ok;
        if (!e.ok) risks.push({ level: "medium", text: t("{to} não conseguiu atender {from}: {result}", { to: label(e.to), from: label(e.from), result: short(rel(e.result)) }) });
        break;
      }
      case "node.started":
        step(e.nodeId).visits = Math.max(step(e.nodeId).visits, e.visit);
        break;
      case "node.finished": {
        const s = step(e.nodeId);
        s.costUsd += e.costUsd;
        s.usage = addUsage(s.usage, e.usage);
        s.durationMs += e.durationMs;
        s.summary = short(rel(outputSummary(e.output)).trim());
        if (isReviewOutput(e.output) && !e.branch) {
          const n = (rejects.get(e.nodeId) ?? 0) + (e.output.aprovado ? 0 : 1);
          rejects.set(e.nodeId, n);
          review = { nodeId: e.nodeId, label: s.label, approved: e.output.aprovado, rounds: 0, report: rel(e.output.relatorio).trim(), fixes: rel(e.output.correcoes).trim() };
        }
        s.failed = undefined;
        for (const f of e.changes?.files ?? []) {
          const cur = files.get(f.path) ?? { path: f.path, additions: 0, deletions: 0, by: [] };
          cur.additions += f.additions;
          cur.deletions += f.deletions;
          if (!cur.by.includes(s.label)) cur.by.push(s.label);
          files.set(f.path, cur);
        }
        const out = e.output as Partial<CheckOutput> | undefined;
        if (s.type === "check" && out && Array.isArray(out.verificacoes)) {
          checks.set(e.nodeId, {
            nodeId: e.nodeId,
            label: s.label,
            passou: !!out.passou,
            problems: (out.problemas ?? []).map(rel),
            rows: out.verificacoes.map((v) => ({
              name: v.nome,
              before: v.antes ? metricText(v.antes as Record<string, unknown>, "") || t("passou") : undefined,
              after: metricText(v.depois as Record<string, unknown>, v.ok ? t("passou") : t("falhou")),
              comparison: v.comparacao,
              ok: v.ok,
              skipped: v.pulado,
            })),
          });
        }
        break;
      }
      case "node.failed":
        step(e.nodeId).failed = rel(e.error);
        break;
      case "permission.resolved":
        if (!e.allowed) risks.push({ level: "info", text: t("{step} pediu para usar {tool} ({detail}) e foi negado", { step: label(e.nodeId), tool: e.tool, detail: rel(e.detail) }) });
        else if (e.tool === "Bash") risks.push({ level: "info", text: t("{step} rodou com sua permissão: {detail}", { step: label(e.nodeId), detail: rel(e.detail) }) });
        break;
    }
  }

  // ── Pontos de atenção ────────────────────────────────────────────────
  for (const c of checks.values()) {
    for (const r of c.rows) {
      if (r.comparison === "worse") risks.push({ level: "high", text: t('{name} piorou em "{label}": {before} → {after}', { name: r.name, label: c.label, before: r.before ?? "?", after: r.after }) });
      else if (!r.ok && !r.skipped) risks.push({ level: "medium", text: t('{name} está falhando em "{label}" ({after})', { name: r.name, label: c.label, after: r.after }) });
    }
    if (c.problems.some((p) => p.startsWith("[Segredos]"))) risks.unshift({ level: "high", text: t("Há senhas ou chaves no código (veja a verificação de segredos)") });
  }
  for (const s of steps.values()) if (s.failed) risks.push({ level: "high", text: t("{step} falhou: {error}", { step: s.label, error: s.failed }) });
  const fileList = [...files.values()].sort((a, b) => b.additions + b.deletions - (a.additions + a.deletions));
  for (const rule of SENSITIVE) {
    const hits = fileList.filter((f) => rule.re.test(f.path));
    if (hits.length) risks.push({ level: "medium", text: `${rule.why}: ${hits.map((f) => f.path).join(", ")}` });
  }
  const additions = fileList.reduce((n, f) => n + f.additions, 0);
  const deletions = fileList.reduce((n, f) => n + f.deletions, 0);
  if (additions + deletions > BIG_CHANGE_LINES) {
    risks.push({ level: "medium", text: t("Mudança grande ({n} linhas): mais difícil de revisar com segurança", { n: additions + deletions }) });
  }
  if (fileList.length > 0 && checks.size === 0) {
    risks.push({ level: "medium", text: t("Nada foi verificado automaticamente: adicione uma etapa Verificação para medir antes × depois") });
  }
  // Num pedido do chat que só respondeu (ninguém mexeu em arquivos), não chegar à verificação é o normal.
  if (baseline.length > 0 && checks.size === 0 && finished && fileList.length > 0) {
    risks.push({ level: "info", text: t("O projeto foi medido no início, mas a execução parou antes de chegar à verificação") });
  }

  const order: Record<RiskLevel, number> = { high: 0, medium: 1, info: 2 };
  risks.sort((a, b) => order[a.level] - order[b.level]);

  const first = sorted[0];
  const last = sorted.at(-1);
  const status: RunReport["status"] = finished?.type === "run.finished" ? finished.status : "running";
  return {
    // No modo conversa, as instruções do chat vão junto com o pedido: o relatório mostra só o que a pessoa pediu.
    task: started?.type === "run.started" ? started.task.replace(/\n\n\(Instruções desta conversa: [\s\S]*\)$/, "") : "",
    cwd,
    status,
    reason: finished?.type === "run.finished" && finished.reason ? `${finished.reason}${finished.message ? `: ${finished.message}` : ""}` : undefined,
    costUsd: finished?.type === "run.finished" ? finished.costUsd : [...steps.values()].reduce((n, s) => n + s.costUsd, 0),
    ...((): { usage?: TokenUsage } => {
      const usage = [...steps.values()].reduce<TokenUsage | undefined>((acc, s) => addUsage(acc, s.usage), undefined);
      return usage ? { usage } : {};
    })(),
    durationMs: first && last ? Date.parse(last.ts) - Date.parse(first.ts) : 0,
    startedAt: first?.ts,
    branch: started?.type === "run.started" ? started.workspace?.branch : undefined,
    files: fileList,
    additions,
    deletions,
    // Fim e Decisão só repassam a saída anterior: repetiriam o que a etapa de antes já mostrou. O chat direto também
    // só repassa o pedido (com equipe, ele é o coordenador e aparece).
    steps: [...steps.values()].filter((s) => s.type !== "end" && s.type !== "router" && s.type !== "trigger" && !(s.type === "chat" && !s.costUsd)),
    calls: [...calls.values()],
    checks: [...checks.values()],
    risks,
    // Aprovou: cada reprovação foi uma volta. Reprovou no fim: a última não voltou para ninguém (ou ainda vai voltar).
    ...(review ? { review: { ...review, rounds: Math.max(0, (rejects.get(review.nodeId) ?? 0) - (review.approved ? 0 : 1)) } } : {}),
  };
}

const STATUS_TEXT: Record<RunReport["status"], string> = {
  running: t("em andamento"),
  completed: t("concluída"),
  failed: t("falhou"),
  cancelled: t("cancelada"),
  interrupted: t("interrompida"),
};

const CMP_TEXT: Record<Comparison, string> = { better: t("melhorou"), worse: t("piorou"), same: t("igual"), no_baseline: "—" };

const duration = (ms: number) => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);

export const formatDuration = duration;
export const comparisonText = (c: Comparison) => CMP_TEXT[c];

/** "Revisão aprovada · 2 voltas para correção". */
export function reviewHeadline(r: Pick<ReportReview, "approved" | "rounds" | "label">): string {
  const rounds = r.rounds === 0 ? t("de primeira") : r.rounds === 1 ? t("1 volta para correção") : t("{n} voltas para correção", { n: r.rounds });
  if (r.approved) return t("Revisão aprovada ({label}) · {rounds}", { label: r.label, rounds });
  return r.rounds === 0 ? t("Revisão reprovada ({label})", { label: r.label }) : t("Revisão reprovada ({label}) · depois de {rounds}", { label: r.label, rounds });
}

/** O relatório em Markdown, para colar num PR, numa issue ou mandar para alguém. */
export function reportMarkdown(r: RunReport): string {
  const lines: string[] = [];
  lines.push(`# ${t("Relatório da execução")}`, "");
  lines.push(`**${t("Tarefa:")}** ${r.task}`, "");
  lines.push(
    `**${t("Resultado:")}** ${STATUS_TEXT[r.status]}${r.reason ? ` (${r.reason})` : ""} · ${duration(r.durationMs)} · ${t("US$ {v}", { v: r.costUsd.toFixed(4) })}${r.usage ? ` · ${tokensText(r.usage)}` : ""}${r.branch ? ` · branch \`${r.branch}\`` : ""}`,
    "",
  );
  if (r.review) {
    lines.push(`## ${reviewHeadline(r.review)}`, "", r.review.report, "");
    if (!r.review.approved && r.review.fixes) lines.push(`### ${t("O que voltou para corrigir")}`, "", r.review.fixes, "");
  }
  if (r.risks.length) {
    lines.push(`## ${t("Pontos de atenção")}`, "");
    for (const k of r.risks) lines.push(`- ${k.level === "high" ? "🔴" : k.level === "medium" ? "🟡" : "ℹ️"} ${k.text}`);
    lines.push("");
  }
  for (const c of r.checks) {
    lines.push(
      `## ${t("Verificação: {label} — {result}", { label: c.label, result: c.passou ? t("passou") : t("reprovou") })}`,
      "",
      `| ${t("Verificação")} | ${t("Antes")} | ${t("Depois")} | |`,
      "|---|---|---|---|",
    );
    for (const row of c.rows) lines.push(`| ${row.name} | ${row.skipped ? t("pulado") : (row.before ?? "—")} | ${row.skipped ? row.skipped : row.after} | ${CMP_TEXT[row.comparison]} |`);
    if (c.problems.length) {
      lines.push("", t("Problemas:"));
      for (const p of c.problems) lines.push(`- \`${p}\``);
    }
    lines.push("");
  }
  if (r.files.length) {
    lines.push(`## ${t("Arquivos alterados")} (+${r.additions} −${r.deletions})`, "");
    for (const f of r.files) lines.push(`- \`${f.path}\` +${f.additions} −${f.deletions} (${f.by.join(", ")})`);
    lines.push("");
  }
  if (r.calls.length) {
    lines.push(`## ${t("Chamadas entre agentes")}`, "");
    for (const c of r.calls) lines.push(`- ${c.from} → ${c.to}${c.ok === false ? ` (${t("falhou")})` : ""}: ${c.request}`);
    lines.push("");
  }
  lines.push(`## ${t("Etapas")}`, "");
  for (const s of r.steps) {
    lines.push(`### ${s.label}${s.visits > 1 ? ` (${t("{n} vezes", { n: s.visits })})` : ""}${s.costUsd ? ` · ${t("US$ {v}", { v: s.costUsd.toFixed(4) })}` : ""}${s.usage ? ` · ${tokensText(s.usage)}` : ""}`);
    if (s.failed) lines.push("", t("Falhou: {error}", { error: s.failed }));
    if (s.summary) lines.push("", s.summary);
    lines.push("");
  }
  return lines.join("\n").trimEnd() + "\n";
}
