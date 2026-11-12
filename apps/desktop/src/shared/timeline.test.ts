import { describe, expect, it } from "vitest";
import type { RunEvent } from "@malha/engine/types";
import { buildTimeline, timelineCsv, type AuditEntry, type TimelineRun } from "./timeline";

const ev = (runId: string, seq: number, ts: string, body: Record<string, unknown>) => ({ runId, seq, ts, ...body }) as unknown as RunEvent;

const runs: TimelineRun[] = [
  {
    id: "r1",
    graphId: "loja-pipe",
    task: "Criar o carrinho",
    cwd: "C:/wt/r1",
    status: "completed",
    reason: null,
    costUsd: 0.5,
    startedAt: "2026-11-10T10:00:00Z",
    finishedAt: "2026-11-10T10:05:00Z",
    events: [
      ev("r1", 0, "2026-11-10T10:00:00Z", { type: "run.started", graphId: "loja-pipe", graphName: "Dev da loja", task: "Criar o carrinho", cwd: "C:/wt/r1", workspace: { kind: "worktree", repo: "C:/loja", path: "C:/wt/r1", branch: "malha/run-r1", baseCommit: "abc" } }),
      ev("r1", 3, "2026-11-10T10:02:00Z", { type: "node.finished", nodeId: "dev", visit: 1, output: {}, costUsd: 0.3, durationMs: 1, changes: { files: [{ path: "a.ts" }, { path: "b.ts" }], additions: 1, deletions: 0, patch: "", truncated: false } }),
      ev("r1", 4, "2026-11-10T10:03:00Z", { type: "gate.decided", nodeId: "dev", approved: false, rework: true, comment: "use inglês", agent: "Dev" }),
      ev("r1", 7, "2026-11-10T10:04:00Z", { type: "node.finished", nodeId: "dev", visit: 2, output: {}, costUsd: 0.2, durationMs: 1, changes: { files: [{ path: "a.ts" }], additions: 1, deletions: 0, patch: "", truncated: false } }),
      ev("r1", 8, "2026-11-10T10:04:30Z", { type: "gate.decided", nodeId: "dev", approved: true, agent: "Dev" }),
      ev("r1", 12, "2026-11-10T11:00:00Z", { type: "workspace.integrated", branch: "malha/run-r1", into: "main", commit: "def" }),
    ],
  },
  {
    id: "r2",
    graphId: "site",
    task: "Outro projeto",
    cwd: "C:/site",
    status: "running",
    reason: null,
    costUsd: 0.1,
    startedAt: "2026-11-11T10:00:00Z",
    finishedAt: null,
    events: [],
  },
  { id: "r3", graphId: "agente-x1", task: "Oi", cwd: "C:/loja/sub", status: "running", reason: null, costUsd: 0, startedAt: "2026-11-11T12:00:00Z", finishedAt: null, events: [], live: true },
];
const audit: AuditEntry[] = [
  { id: "a1", at: "2026-11-10T12:00:00Z", kind: "pr", repo: "C:/loja", url: "https://github.com/x/pull/1", title: "Carrinho", branch: "feat", base: "main" },
  { id: "a2", at: "2026-11-10T09:00:00Z", kind: "trigger", repo: "C:/loja", runId: "r1", name: "Toda manhã" },
  { id: "a3", at: "2026-11-10T13:00:00Z", kind: "lesson", agent: "Dev", text: "use inglês", source: "approval", runId: "r1" },
];
const inLoja = (repo: string | undefined) => !!repo && repo.toLowerCase().startsWith("c:/loja");

describe("linha do tempo", () => {
  it("junta execuções, decisões e o registro, só do projeto, mais recentes primeiro", () => {
    const t = buildTimeline("2026-11-01T00:00:00Z", runs, audit, inLoja, (id) => (id === "agente-x1" ? "Ajudante" : undefined));
    expect(t.items.map((i) => i.kind)).toEqual(["run", "pr", "integrated", "approval", "approval", "run"]);
    const r1 = t.items.find((i) => i.kind === "run" && i.runId === "r1");
    expect(r1).toMatchObject({ name: "Dev da loja", repo: "C:/loja", steps: 2, files: 2, trigger: "Toda manhã", conversation: false });
    const r3 = t.items.find((i) => i.kind === "run" && i.runId === "r3");
    expect(r3).toMatchObject({ name: "Ajudante", status: "running", conversation: true });
    // A lição sem pasta não entra num projeto; o gatilho só marca a execução
    expect(t.items.some((i) => i.kind === "lesson")).toBe(false);
    expect(t.totals).toEqual({ runs: 2, failed: 0, costUsd: 0.5, approvals: 1, corrections: 1, lessons: 0, shipped: 2 });
  });

  it("em todos os projetos entra tudo; 'running' sem estar rodando foi interrompida", () => {
    const t = buildTimeline("2026-11-01T00:00:00Z", runs, audit, () => true, () => undefined);
    expect(t.items.find((i) => i.kind === "run" && i.runId === "r2")).toMatchObject({ status: "interrupted", name: "site" });
    expect(t.totals.lessons).toBe(1);
  });

  it("CSV com aspas onde precisa", () => {
    const t = buildTimeline("2026-11-01T00:00:00Z", runs, audit, inLoja, () => undefined);
    const csv = timelineCsv(t.items.slice(0, 1), () => 'Rodou "Dev", ok');
    expect(csv.split("\n")[1]).toContain('"Rodou ""Dev"", ok"');
  });
});
