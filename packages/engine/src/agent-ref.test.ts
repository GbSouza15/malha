import { parseGraph } from "@malha/graph-schema";
import { describe, expect, it } from "vitest";
import { runGraph } from "./executor.js";

describe("etapa que chama um agente salvo", () => {
  it("sem a troca pelo agente de verdade, não roda pela metade", async () => {
    const graph = parseGraph({ version: 1, id: "p", name: "p", entry: "s", nodes: [{ id: "s", label: "Revisão", type: "agent", role: "r", systemPrompt: "x", agentId: "a1" }] });
    let called = false;
    const runner = { run: async () => (called = true) } as never;
    await expect(runGraph({ graph, task: "t", cwd: ".", runner })).rejects.toThrow(/"Revisão" chama um agente salvo no app/);
    expect(called).toBe(false);
  });
});
