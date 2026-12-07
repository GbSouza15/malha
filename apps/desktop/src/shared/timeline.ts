import type { FailureReason, RunEvent, RunStatus } from "@malha/engine/types";
import type { LessonSource } from "./lessons";

// Linha do tempo (auditoria) de um projeto: tudo o que aconteceu nele, quem fez e quanto custou. As execuções e o
// que acontece dentro delas vêm do histórico das runs; o que você faz fora delas (merge, PR, rejeitar um trecho,
// lições, memória do projeto) fica num registro próprio. `repo` diz de que pasta é (é por ela que se sabe o projeto).

interface Base {
  id: string;
  at: string;
  repo?: string;
}

/** O que fica no registro de ações. */
export type AuditEntry = Base &
  (
    | { kind: "merge"; source: string; target: string; commit: string }
    | { kind: "merge.undone"; target: string }
    | { kind: "pr"; url: string; title: string; branch: string; base: string }
    | { kind: "pr.merged"; url: string; title: string; base: string }
    | { kind: "pr.reviewed"; url: string; title: string; number: number; decision: "COMMENT" | "APPROVE" | "REQUEST_CHANGES"; comments: number }
    | { kind: "reject"; runId: string; path: string }
    | { kind: "lesson"; agent: string; text: string; source: LessonSource; runId?: string }
    | { kind: "memory"; project: string; how: "mapped" | "edited" }
    | { kind: "trigger"; runId: string; name: string }
    | { kind: "chat.integrated" | "chat.discarded"; title: string; branch: string; into?: string }
    | { kind: "chat.undone"; title: string; runId: string; restored: number; kept: number }
    | { kind: "project.checks"; name: string; checks: string[] }
    | { kind: "project.connectors"; name: string; connectors: string[] }
    | { kind: "email"; to: string; subject: string; ok: boolean; error?: string }
    | { kind: "terminal"; command: string }
    | { kind: "action"; name: string; host: string; ok: boolean; status?: number; error?: string; by: "agent" | "test" }
  );

export type TimelineItem =
  | (Base & {
      kind: "run";
      runId: string;
      graphId: string;
      name: string;
      task: string;
      status: RunStatus | "running" | "interrupted";
      reason: FailureReason | null;
      costUsd: number;
      finishedAt: string | null;
      /** Etapas que terminaram (contando as refeitas). */
      steps: number;
      /** Arquivos diferentes que as etapas mudaram. */
      files: number;
      /** Disparada por um gatilho (o nome dele). */
      trigger?: string;
      /** Um pedido numa conversa com um agente. */
      conversation: boolean;
    })
  | (Base & { kind: "approval"; runId: string; name: string; step: string; label?: string; agent?: string; approved: boolean; rework: boolean; comment?: string })
  | (Base & { kind: "integrated" | "discarded"; runId: string; name: string; branch: string; into?: string })
  | Exclude<AuditEntry, { kind: "trigger" }>;

export type TimelineKind = TimelineItem["kind"];

export interface TimelineTotals {
  runs: number;
  failed: number;
  costUsd: number;
  approvals: number;
  /** Devolvidos ou reprovados por você. */
  corrections: number;
  lessons: number;
  /** Merges, integrações e PRs. */
  shipped: number;
}

export interface TimelineData {
  since: string;
  items: TimelineItem[];
  totals: TimelineTotals;
}

/** Os eventos de cada run que a linha do tempo lê (não precisa do andamento inteiro). */
export const TIMELINE_EVENT_TYPES = ["run.started", "node.finished", "gate.decided", "workspace.integrated", "workspace.discarded"] as const;

export interface TimelineRun {
  id: string;
  graphId: string;
  task: string;
  cwd: string;
  status: RunStatus | "running";
  reason: FailureReason | null;
  costUsd: number;
  startedAt: string;
  finishedAt: string | null;
  events: RunEvent[];
  /** A pasta original de uma conversa isolada (o cwd da run é o worktree dela). */
  conversationRepo?: string;
  /** Ainda rodando agora? (sem isso, "running" no banco quer dizer que foi interrompida) */
  live?: boolean;
}

/** Junta as runs e o registro, só do que `inScope` aceita, mais recentes primeiro. */
export function buildTimeline(
  since: string,
  runs: TimelineRun[],
  audit: AuditEntry[],
  inScope: (repo: string | undefined) => boolean,
  nameOf: (graphId: string) => string | undefined,
): TimelineData {
  const items: TimelineItem[] = [];
  const triggers = new Map<string, string>();
  for (const a of audit) if (a.kind === "trigger") triggers.set(a.runId, a.name);

  for (const r of runs) {
    const started = r.events.find((e) => e.type === "run.started");
    const st = started?.type === "run.started" ? started : undefined;
    const repo = st?.workspace?.repo ?? r.conversationRepo ?? r.cwd;
    if (!inScope(repo)) continue;
    const name = st?.graphName || nameOf(r.graphId) || r.graphId;
    const files = new Set<string>();
    let steps = 0;
    for (const e of r.events) {
      if (e.type === "node.finished") {
        steps++;
        for (const f of e.changes?.files ?? []) files.add(f.path);
      } else if (e.type === "gate.decided") {
        items.push({
          kind: "approval",
          id: `${r.id}:gate:${e.seq}`,
          at: e.ts,
          repo,
          runId: r.id,
          name,
          step: e.nodeId,
          ...(e.label ? { label: e.label } : {}),
          ...(e.agent ? { agent: e.agent } : {}),
          approved: e.approved,
          rework: e.rework === true,
          ...(e.comment ? { comment: e.comment } : {}),
        });
      } else if (e.type === "workspace.integrated" || e.type === "workspace.discarded") {
        items.push({
          kind: e.type === "workspace.integrated" ? "integrated" : "discarded",
          id: `${r.id}:ws:${e.seq}`,
          at: e.ts,
          repo,
          runId: r.id,
          name,
          branch: e.branch,
          ...(e.type === "workspace.integrated" ? { into: e.into } : {}),
        });
      }
    }
    const trigger = triggers.get(r.id);
    items.push({
      kind: "run",
      id: r.id,
      at: r.startedAt,
      repo,
      runId: r.id,
      graphId: r.graphId,
      name,
      task: r.task,
      status: r.status === "running" && !r.live ? "interrupted" : r.status,
      reason: r.reason,
      costUsd: r.costUsd,
      finishedAt: r.finishedAt,
      steps,
      files: files.size,
      ...(trigger ? { trigger } : {}),
      conversation: r.graphId.startsWith("agente-") || r.conversationRepo !== undefined,
    });
  }
  for (const a of audit) {
    if (a.kind === "trigger" || a.at < since || !inScope(a.repo)) continue;
    items.push(a);
  }
  items.sort((a, b) => b.at.localeCompare(a.at));

  const totals: TimelineTotals = { runs: 0, failed: 0, costUsd: 0, approvals: 0, corrections: 0, lessons: 0, shipped: 0 };
  for (const i of items) {
    if (i.kind === "run") {
      totals.runs++;
      totals.costUsd += i.costUsd;
      if (i.status === "failed") totals.failed++;
    } else if (i.kind === "approval") {
      if (i.approved) totals.approvals++;
      else totals.corrections++;
    } else if (i.kind === "lesson") totals.lessons++;
    else if (i.kind === "merge" || i.kind === "integrated" || i.kind === "pr" || i.kind === "pr.merged" || i.kind === "chat.integrated") totals.shipped++;
  }
  return { since, items, totals };
}

/** A linha do tempo em CSV (para guardar ou mandar para alguém). */
export function timelineCsv(items: TimelineItem[], describe: (i: TimelineItem) => string): string {
  const cell = (v: string | number | undefined) => {
    const s = v === undefined ? "" : String(v);
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = [["quando", "tipo", "o que", "custo (US$)", "execução"].map(cell).join(",")];
  for (const i of items) rows.push([i.at, i.kind, describe(i), i.kind === "run" ? i.costUsd.toFixed(4) : "", "runId" in i ? (i.runId ?? "") : ""].map(cell).join(","));
  return rows.join("\n");
}
