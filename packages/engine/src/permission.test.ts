import { describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import { runGraph } from "./executor.js";
import type { AgentRunRequest, AgentRunResult, AgentRunner, PermissionRequest, RunEvent } from "./types.js";

const graph = parseGraph({
  version: 1,
  id: "g",
  name: "g",
  entry: "dev",
  nodes: [{ id: "dev", type: "agent", role: "dev", systemPrompt: "x", permissionMode: "manual" }, { id: "fim", type: "end" }],
  edges: [{ id: "a", from: "dev", to: "fim" }],
});

/** Agente que pede para rodar um comando e devolve a resposta que recebeu. */
class Asking implements AgentRunner {
  async run(req: AgentRunRequest): Promise<AgentRunResult> {
    req.onProgress?.({ kind: "text", text: "vou instalar" });
    const allowed = (await req.askPermission?.({ tool: "Bash", detail: "npm install" })) ?? false;
    return { output: { allowed }, text: "", costUsd: 0 };
  }
}

const collect = () => {
  const events: RunEvent[] = [];
  return { events, sink: { emit: (e: RunEvent) => void events.push(e) } };
};

describe("permissão pedida pelo agente", () => {
  it("pergunta ao handler, registra pedido e resposta e devolve a decisão ao agente", async () => {
    const { events, sink } = collect();
    const asked: PermissionRequest[] = [];
    const res = await runGraph({
      graph,
      task: "t",
      cwd: ".",
      runner: new Asking(),
      sink,
      permission: async (req) => (asked.push(req), { allow: true }),
    });
    expect(res.status).toBe("completed");
    expect(res.outputs["dev"]).toEqual({ allowed: true });
    expect(asked).toEqual([expect.objectContaining({ nodeId: "dev", visit: 1, tool: "Bash", detail: "npm install" })]);
    const types = events.map((e) => e.type);
    // O pedido aparece depois do passo que o antecedeu e antes do fim do nó.
    expect(types.indexOf("node.progress")).toBeLessThan(types.indexOf("permission.requested"));
    expect(types.indexOf("permission.requested")).toBeLessThan(types.indexOf("permission.resolved"));
    expect(types.indexOf("permission.resolved")).toBeLessThan(types.indexOf("node.finished"));
    expect(events.find((e) => e.type === "permission.resolved")).toMatchObject({ allowed: true, detail: "npm install" });
  });

  it("sem handler, nega sem perguntar", async () => {
    const { events, sink } = collect();
    const res = await runGraph({ graph, task: "t", cwd: ".", runner: new Asking(), sink });
    expect(res.outputs["dev"]).toEqual({ allowed: false });
    expect(events.some((e) => e.type === "permission.requested")).toBe(false);
  });
});
