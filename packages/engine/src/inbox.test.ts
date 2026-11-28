import { describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import { runGraph, type AgentInbox } from "./executor.js";
import type { AgentRunRequest, AgentRunResult, RunEvent } from "./types.js";

const agent = (id: string) => ({ id, type: "agent", role: id, systemPrompt: "" });
const graph = parseGraph({
  version: 1,
  id: "g",
  name: "g",
  entry: "dev",
  nodes: [agent("dev"), agent("rev")],
  edges: [{ id: "a", from: "dev", to: "rev" }],
});

function inbox(): AgentInbox & { push(id: string, text: string): void } {
  const box = new Map<string, string[]>();
  return {
    push: (id, text) => box.set(id, [...(box.get(id) ?? []), text]),
    take: (id) => {
      const notes = box.get(id) ?? [];
      box.delete(id);
      return notes;
    },
    has: (id) => (box.get(id)?.length ?? 0) > 0,
  };
}

describe("recado para um agente", () => {
  it("recado antes de ele começar: entra no primeiro pedido dele", async () => {
    const box = inbox();
    box.push("rev", "confira o SonarQube");
    const seen: AgentRunRequest[] = [];
    const events: RunEvent[] = [];
    const runner = { run: async (r: AgentRunRequest): Promise<AgentRunResult> => (seen.push(r), { output: { text: "ok" }, text: "ok", costUsd: 0 }) };
    const res = await runGraph({ graph, task: "T", cwd: ".", runner, inbox: box, sink: { emit: (e) => void events.push(e) } });
    expect(res.status).toBe("completed");
    expect(seen.map((r) => r.node.id)).toEqual(["dev", "rev"]);
    expect(seen[1]!.prompt).toContain("# Recado da pessoa para você\n- confira o SonarQube");
    expect(events.filter((e) => e.type === "note.delivered")).toMatchObject([{ nodeId: "rev", text: "confira o SonarQube" }]);
  });

  it("recado enquanto ele trabalha: ele volta assim que termina, com o recado, e só depois o fluxo segue", async () => {
    const box = inbox();
    const seen: AgentRunRequest[] = [];
    const runner = {
      run: async (r: AgentRunRequest): Promise<AgentRunResult> => {
        seen.push(r);
        // O recado chega no meio da primeira visita do Dev
        if (r.node.id === "dev" && seen.filter((x) => x.node.id === "dev").length === 1) box.push("dev", "use a biblioteca X");
        return { output: { text: `${r.node.id} feito` }, text: "", costUsd: 0 };
      },
    };
    const res = await runGraph({ graph, task: "T", cwd: ".", runner, inbox: box });
    expect(res.status).toBe("completed");
    expect(seen.map((r) => r.node.id)).toEqual(["dev", "dev", "rev"]);
    expect(seen[1]!.prompt).toContain("use a biblioteca X");
    expect(seen[1]!.prompt).toContain("dev feito");
  });
});
