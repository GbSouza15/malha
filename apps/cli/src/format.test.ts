import { describe, expect, it } from "vitest";
import type { RunEvent } from "@malha/engine";
import { formatEvent, summarize } from "./format.js";

const base = { runId: "abcdef12-0000", seq: 1, ts: "2026-01-01T00:00:00.000Z" };

describe("summarize", () => {
  it("trunca saídas longas", () => {
    expect(summarize("x".repeat(500), 10)).toBe("xxxxxxxxxx…");
  });
  it("serializa objetos", () => {
    expect(summarize({ ok: true })).toBe('{"ok":true}');
  });
});

describe("formatEvent", () => {
  it("mostra custo e saída em node.finished", () => {
    const e: RunEvent = { ...base, type: "node.finished", nodeId: "dev", visit: 1, output: { ok: 1 }, costUsd: 0.1234, durationMs: 2500 };
    const line = formatEvent(e)!;
    expect(line).toContain("dev");
    expect(line).toContain("2.5s");
    expect(line).toContain("US$ 0.1234");
    expect(line).toContain('{"ok":1}');
  });

  it("mostra motivo da falha em run.finished", () => {
    const e: RunEvent = { ...base, type: "run.finished", status: "failed", reason: "visit_limit", message: "estourou", costUsd: 1 };
    expect(formatEvent(e)).toContain("visit_limit: estourou");
  });

  it("ignora gate.requested", () => {
    expect(formatEvent({ ...base, type: "gate.requested", nodeId: "g", prompt: "?" })).toBeUndefined();
  });
});

describe("formatEvent: fase 3", () => {
  it("mostra o progresso do agente com o tipo (ferramenta ou texto)", () => {
    expect(formatEvent({ ...base, type: "node.progress", nodeId: "dev", visit: 1, kind: "tool", text: "Read a.txt" })).toContain("⚙ Read a.txt");
    expect(formatEvent({ ...base, type: "node.progress", nodeId: "dev", visit: 1, kind: "text", text: "pensando" })).toContain("… pensando");
  });

  it("resume as mudanças em arquivos no fim do nó", () => {
    const e: RunEvent = {
      ...base,
      type: "node.finished",
      nodeId: "dev",
      visit: 1,
      output: {},
      costUsd: 0,
      durationMs: 1000,
      changes: { files: [{ path: "a", additions: 3, deletions: 1, binary: false }], additions: 3, deletions: 1, patch: "", truncated: false },
    };
    expect(formatEvent(e)).toContain("1 arquivo(s) +3 -1");
  });

  it("anuncia a retomada", () => {
    expect(formatEvent({ ...base, type: "run.resumed", fromNode: "rev" })).toContain('retomada a partir de "rev"');
  });
});
