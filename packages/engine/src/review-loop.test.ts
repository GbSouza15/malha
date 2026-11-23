import { describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import { runGraph } from "./executor.js";
import { expandReviews, REVIEW_OUTPUT_SCHEMA } from "./review-loop.js";
import type { AgentRunRequest, AgentRunResult } from "./types.js";

const agent = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: "agent", role: id, systemPrompt: `Você é ${id}.`, ...extra });

// dev → revisor, e só: a volta e o fim vêm da opção de revisão
const graph = (maxRounds?: number, after = false) =>
  parseGraph({
    version: 1,
    id: "rev",
    name: "revisão",
    entry: "dev",
    nodes: [agent("dev"), agent("rev", { label: "Revisor", review: { returnTo: "dev", ...(maxRounds ? { maxRounds } : {}) } }), ...(after ? [agent("doc")] : [])],
    edges: [{ id: "a", from: "dev", to: "rev" }, ...(after ? [{ id: "b", from: "rev", to: "doc" }] : [])],
  });

/** O revisor reprova as `rejects` primeiras vezes. */
function fakeRunner(rejects: number) {
  const seen: AgentRunRequest[] = [];
  let reviews = 0;
  return {
    seen,
    runner: {
      run: async (req: AgentRunRequest): Promise<AgentRunResult> => {
        seen.push(req);
        const id = req.node.id;
        const output =
          id === "rev"
            ? ++reviews > rejects
              ? { aprovado: true, relatorio: "## Tudo certo", correcoes: "" }
              : { aprovado: false, relatorio: `relatório ${reviews}`, correcoes: `corrigir item ${reviews}` }
            : { text: `${id} feito` };
        return { output, text: JSON.stringify(output), costUsd: 0, sessionId: `s-${id}` };
      },
    },
  };
}

describe("revisão com volta", () => {
  it("monta a saída do revisor, as instruções e a ligação de volta antes das outras", () => {
    const g = expandReviews(graph(4, true));
    const rev = g.nodes.find((n) => n.id === "rev")!;
    expect(rev.type === "agent" && rev.outputSchema).toEqual(REVIEW_OUTPUT_SCHEMA);
    expect(rev.type === "agent" && rev.systemPrompt).toContain("Como entregar a revisão");
    expect(g.edges[0]).toMatchObject({ from: "rev", to: "dev", condition: { path: "aprovado", equals: false } });
    expect(g.limits.maxVisitsPerNode).toBe(5);
    expect(expandReviews(graph(8)).limits.maxVisitsPerNode).toBe(9);
  });

  it("reprovou: volta para o dev só com o que corrigir; aprovou: termina com o relatório", async () => {
    const { seen, runner } = fakeRunner(1);
    const res = await runGraph({ graph: graph(), task: "TAREFA", cwd: "/repo", runner });
    expect(res.status).toBe("completed");
    expect(seen.map((r) => r.node.id)).toEqual(["dev", "rev", "dev", "rev"]);
    const fix = seen[2]!.prompt;
    expect(fix).toContain("## O que corrigir\ncorrigir item 1");
    expect(fix).not.toContain("TAREFA"); // continua a sessão do dev
    expect(seen[2]!.session).toEqual({ resume: "s-dev" });
    expect(res.outputs["rev"]).toMatchObject({ aprovado: true, relatorio: "## Tudo certo" });
  });

  it("aprovou com uma etapa depois: segue por ela", async () => {
    const { seen, runner } = fakeRunner(0);
    const res = await runGraph({ graph: graph(undefined, true), task: "T", cwd: "/repo", runner });
    expect(res.status).toBe("completed");
    expect(seen.map((r) => r.node.id)).toEqual(["dev", "rev", "doc"]);
    expect(seen[2]!.prompt).toContain("A revisão aprovou.");
  });

  it("passou das voltas: para com o motivo, sem rodar o dev de novo", async () => {
    const { seen, runner } = fakeRunner(99);
    const res = await runGraph({ graph: graph(2), task: "T", cwd: "/repo", runner });
    expect(res.status).toBe("failed");
    expect(res.reason).toBe("review_rejected");
    expect(res.message).toContain("2 voltas");
    expect(seen.map((r) => r.node.id)).toEqual(["dev", "rev", "dev", "rev", "dev", "rev"]);
  });

  it("o esquema recusa voltar para si mesmo ou para o que não é agente", () => {
    const bad = (returnTo: string) =>
      parseGraph({ version: 1, id: "g", name: "g", entry: "dev", nodes: [agent("dev"), agent("rev", { review: { returnTo } }), { id: "fim", type: "end" }], edges: [{ id: "a", from: "dev", to: "rev" }] });
    expect(() => bad("rev")).toThrow(/ela mesma/);
    expect(() => bad("fim")).toThrow(/agente/);
    expect(() => bad("x")).toThrow(/não existe/);
  });
});
