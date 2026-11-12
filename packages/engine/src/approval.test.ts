import { parseGraph } from "@malha/graph-schema";
import { describe, expect, it } from "vitest";
import { runGraph } from "./executor.js";
import type { AgentRunner, GateDecision, GateRequest, RunEvent } from "./types.js";

// Agentes que decidem sozinhos e agentes cujo trabalho passa pela sua aprovação, no mesmo pipeline.

const graph = () =>
  parseGraph({
    version: 1,
    id: "aprovacao",
    name: "Aprovação",
    entry: "dev",
    limits: { maxVisitsPerNode: 3 },
    nodes: [
      { id: "dev", type: "agent", label: "Dev", role: "dev", systemPrompt: "faça", approval: true },
      { id: "docs", type: "agent", label: "Docs", role: "docs", systemPrompt: "documente" },
      { id: "fim", type: "end" },
    ],
    edges: [
      { id: "a", from: "dev", to: "docs" },
      { id: "b", from: "docs", to: "fim" },
    ],
  });

function setup(decisions: GateDecision[]) {
  const prompts: Record<string, string[]> = {};
  const asked: GateRequest[] = [];
  const events: RunEvent[] = [];
  const runner: AgentRunner = {
    async run(req) {
      (prompts[req.node.id] ??= []).push(req.prompt);
      const n = prompts[req.node.id]!.length;
      return { output: { text: `${req.node.id} v${n}` }, text: `${req.node.id} v${n}`, costUsd: 0.01 };
    },
  };
  const gate = async (r: GateRequest) => {
    asked.push(r);
    return decisions.shift() ?? { approved: true };
  };
  return { prompts, asked, events, runner, gate, sink: { emit: (e: RunEvent) => void events.push(e) } };
}

describe("aprovação por agente", () => {
  it("o agente marcado espera você aprovar; o outro segue sozinho", async () => {
    const s = setup([{ approved: true }]);
    const res = await runGraph({ graph: graph(), task: "t", cwd: "/p", runner: s.runner, gate: s.gate, sink: s.sink });
    expect(res.status).toBe("completed");
    expect(s.asked).toHaveLength(1); // só o Dev pede aprovação
    expect(s.asked[0]).toMatchObject({ nodeId: "dev", agent: "Dev", context: { text: "dev v1" } });
    expect(s.prompts["docs"]).toHaveLength(1);
  });

  it("reprovar com um pedido devolve a etapa ao agente, que recebe o pedido e o que tinha entregado", async () => {
    const s = setup([{ approved: false, rework: true, comment: "use inglês" }, { approved: true }]);
    const res = await runGraph({ graph: graph(), task: "t", cwd: "/p", runner: s.runner, gate: s.gate, sink: s.sink });
    expect(res.status).toBe("completed");
    expect(s.prompts["dev"]).toHaveLength(2);
    expect(s.prompts["dev"]![1]).toContain("use inglês");
    expect(s.prompts["dev"]![1]).toContain("dev v1");
    expect(s.asked).toHaveLength(2);
    expect(s.events.some((e) => e.type === "node.progress" && e.text === "Devolvido por você: use inglês")).toBe(true);
    // A decisão fica registrada como fato (linha do tempo)
    expect(s.events.filter((e) => e.type === "gate.decided").map((e) => e.type === "gate.decided" && [e.approved, e.rework ?? false, e.comment, e.agent])).toEqual([
      [false, true, "use inglês", "Dev"],
      [true, false, undefined, "Dev"],
    ]);
  });

  it("reprovar sem devolver para a execução", async () => {
    const s = setup([{ approved: false, comment: "não era isso" }]);
    const res = await runGraph({ graph: graph(), task: "t", cwd: "/p", runner: s.runner, gate: s.gate, sink: s.sink });
    expect(res.status).toBe("failed");
    expect(res.reason).toBe("gate_rejected");
    expect(res.message).toContain("não era isso");
    expect(s.prompts["docs"]).toBeUndefined();
  });

  it("devolver demais esbarra no limite de visitas", async () => {
    const again = { approved: false, rework: true, comment: "de novo" };
    const s = setup([again, again, again, again]);
    const res = await runGraph({ graph: graph(), task: "t", cwd: "/p", runner: s.runner, gate: s.gate, sink: s.sink });
    expect(res.status).toBe("failed");
    expect(res.reason).toBe("visit_limit");
  });
});
