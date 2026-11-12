import { describe, expect, it } from "vitest";
import type { RunEvent, RunEventBody } from "@malha/engine";
import { formatEvent } from "./format.js";

const ev = (body: RunEventBody): RunEvent => ({ ...body, runId: "r1", seq: 1, ts: "" }) as RunEvent;

describe("formatEvent: paralelismo e worktree", () => {
  it("mostra o fork com os ramos lado a lado e se são isolados", () => {
    const line = formatEvent(
      ev({ type: "fork.started", nodeId: "f", groupId: "f#1", isolated: true, branches: [{ branchId: "f#1:0", to: "a" }, { branchId: "f#1:1", to: "b" }] }),
    );
    expect(line).toContain('fork "f": a ∥ b');
    expect(line).toContain("worktrees isolados");
    expect(
      formatEvent(ev({ type: "fork.started", nodeId: "f", groupId: "f#1", isolated: false, branches: [{ branchId: "x", to: "a" }, { branchId: "y", to: "b" }] })),
    ).not.toContain("isolados");
  });

  it("explica a falha de um ramo deixando claro que os outros seguem", () => {
    const line = formatEvent(ev({ type: "branch.failed", groupId: "f#1", branchId: "f#1:1", reason: "node_error", message: "quebrou" }));
    expect(line).toContain("os outros seguem");
    expect(line).toContain("quebrou");
  });

  it("mostra chegada ao join, liberação e fim de ramo", () => {
    expect(formatEvent(ev({ type: "join.arrived", nodeId: "j", groupId: "g", branchId: "b1" }))).toContain('chegou ao join "j"');
    expect(formatEvent(ev({ type: "join.released", nodeId: "j", groupId: "g" }))).toContain('join "j" liberado');
    expect(formatEvent(ev({ type: "branch.ended", groupId: "g", branchId: "b1" }))).toContain("terminou sem chegar ao join");
  });

  it("mostra a integração e o descarte do worktree", () => {
    expect(formatEvent(ev({ type: "workspace.integrated", branch: "malha/run-1", into: "main", commit: "abcdef0123" }))).toContain('integrado em "main" (commit abcdef0)');
    expect(formatEvent(ev({ type: "workspace.discarded", branch: "malha/run-1" }))).toContain("descartado");
  });
});
