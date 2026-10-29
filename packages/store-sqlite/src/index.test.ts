import { describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import { runGraph } from "@malha/engine";
import { SqliteRunStore } from "./index.js";

describe("SqliteRunStore", () => {
  it("grava a run completa como sink do engine e permite reconstruir os eventos", async () => {
    const store = new SqliteRunStore(":memory:");
    const graph = parseGraph({
      version: 1,
      id: "g",
      name: "g",
      entry: "dev",
      nodes: [
        { id: "dev", type: "agent", role: "dev", systemPrompt: "x" },
        { id: "fim", type: "end" },
      ],
      edges: [{ id: "a", from: "dev", to: "fim" }],
    });

    const res = await runGraph({
      graph,
      task: "tarefa",
      cwd: "/tmp",
      sink: store,
      runner: { run: async () => ({ output: { text: "ok" }, text: "ok", costUsd: 0.25 }) },
    });

    const run = store.getRun(res.runId);
    expect(run).toMatchObject({ graphId: "g", task: "tarefa", status: "completed", costUsd: 0.25 });
    expect(run?.finishedAt).not.toBeNull();

    const events = store.getEvents(res.runId);
    expect(events.map((e) => e.type)).toEqual([
      "run.started",
      "node.started",
      "node.finished",
      "edge.taken",
      "node.started",
      "node.finished",
      "run.finished",
    ]);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(store.listRuns()).toHaveLength(1);
    store.close();
  });

  it("registra falha com motivo", async () => {
    const store = new SqliteRunStore(":memory:");
    const graph = parseGraph({
      version: 1,
      id: "g",
      name: "g",
      entry: "dev",
      nodes: [{ id: "dev", type: "agent", role: "dev", systemPrompt: "x" }],
    });
    const res = await runGraph({
      graph,
      task: "t",
      cwd: ".",
      sink: store,
      runner: {
        run: async () => {
          throw new Error("boom");
        },
      },
    });
    expect(store.getRun(res.runId)).toMatchObject({ status: "failed", reason: "node_error" });
    store.close();
  });
});
