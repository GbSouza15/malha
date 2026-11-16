import { describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import { runGraph } from "./executor.js";
import type { AgentRunResult, RunEvent } from "./types.js";
import { addUsage, cacheShare, claudeUsage, codexUsage, usageOfEvents } from "./usage.js";

describe("uso de tokens", () => {
  it("Claude: soma todos os modelos do modelUsage (inclui subagentes) e ordena pelo que mais escreveu", () => {
    const u = claudeUsage(
      { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 1, cache_creation_input_tokens: 1 },
      {
        "claude-haiku-5-5": { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 100, cacheCreationInputTokens: 20, costUSD: 0.001 },
        "claude-opus-5-5": { inputTokens: 30, outputTokens: 50, cacheReadInputTokens: 900, cacheCreationInputTokens: 0 },
      },
    );
    expect(u).toEqual({ input: 40, output: 55, cacheRead: 1000, cacheWrite: 20, models: ["claude-opus-5-5", "claude-haiku-5-5"] });
  });

  it("Claude sem modelUsage: usa o usage; zerado (ex.: login expirado) é como não ter", () => {
    expect(claudeUsage({ input_tokens: 3, output_tokens: 4, cache_read_input_tokens: 5, cache_creation_input_tokens: 6 })).toEqual({ input: 3, output: 4, cacheRead: 5, cacheWrite: 6 });
    expect(claudeUsage({ input_tokens: 0, output_tokens: 0 }, {})).toBeUndefined();
    expect(claudeUsage(undefined)).toBeUndefined();
  });

  it("Codex: a entrada já inclui o cache, então a nova é a diferença", () => {
    // Formato real de um turn.completed (Codex 0.167)
    expect(codexUsage({ input_tokens: 16059, cached_input_tokens: 11136, cache_write_input_tokens: 0, output_tokens: 5, reasoning_output_tokens: 0 })).toEqual({
      input: 4923,
      output: 5,
      cacheRead: 11136,
      cacheWrite: 0,
    });
    expect(codexUsage({})).toBeUndefined();
  });

  it("parte do cache e soma por etapa", () => {
    expect(cacheShare({ input: 10, output: 0, cacheRead: 80, cacheWrite: 10 })).toBeCloseTo(0.8);
    expect(cacheShare({ input: 0, output: 5, cacheRead: 0, cacheWrite: 0 })).toBeNull();
    expect(addUsage(undefined, { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 })).toEqual({ input: 1, output: 1, cacheRead: 1, cacheWrite: 1 });
    const u = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 };
    const { total, byNode } = usageOfEvents([
      { type: "node.finished", nodeId: "a", usage: u },
      { type: "node.finished", nodeId: "a", usage: u },
      { type: "node.finished", nodeId: "b" },
      { type: "node.started", nodeId: "b" },
    ]);
    expect(byNode).toEqual({ a: { input: 2, output: 4, cacheRead: 6, cacheWrite: 8 } });
    expect(total).toEqual({ input: 2, output: 4, cacheRead: 6, cacheWrite: 8 });
  });

  it("a etapa de agente grava os tokens no node.finished", async () => {
    const usage = { input: 7, output: 8, cacheRead: 9, cacheWrite: 1 };
    const events: RunEvent[] = [];
    const graph = parseGraph({ version: 1, id: "g", name: "g", entry: "a", nodes: [{ id: "a", type: "agent", role: "a", systemPrompt: "x" }, { id: "fim", type: "end" }], edges: [{ id: "e", from: "a", to: "fim" }] });
    await runGraph({
      graph,
      task: "t",
      cwd: ".",
      runner: { run: async (): Promise<AgentRunResult> => ({ output: { text: "ok" }, text: "ok", costUsd: 0.01, usage }) },
      sink: { emit: (e: RunEvent) => void events.push(e) },
    });
    expect(events.find((e) => e.type === "node.finished" && e.nodeId === "a")).toMatchObject({ usage });
    expect(events.find((e) => e.type === "node.finished" && e.nodeId === "fim")).not.toHaveProperty("usage");
  });
});
