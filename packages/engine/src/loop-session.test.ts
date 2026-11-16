import { describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import { revisitableAgents, runGraph } from "./executor.js";
import type { AgentRunRequest, AgentRunResult, RunEvent } from "./types.js";

const agent = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: "agent", role: id, systemPrompt: `Você é ${id}.`, ...extra });

// dev ⇄ revisor até aprovar
const graph = parseGraph({
  version: 1,
  id: "laco",
  name: "laço",
  entry: "dev",
  nodes: [agent("dev"), agent("rev"), agent("doc"), { id: "fim", type: "end" }],
  edges: [
    { id: "a", from: "dev", to: "rev" },
    { id: "b", from: "rev", to: "dev", condition: { path: "approved", equals: false } },
    { id: "c", from: "rev", to: "doc", condition: { path: "approved", equals: true } },
    { id: "d", from: "doc", to: "fim" },
  ],
});

describe("voltar a uma etapa continua a sessão dela", () => {
  it("só as etapas que podem voltar (laço ou aprovação) guardam sessão", () => {
    expect([...revisitableAgents(graph)].sort()).toEqual(["dev", "rev"]);
    const approval = parseGraph({ version: 1, id: "g", name: "g", entry: "a", nodes: [agent("a", { approval: true }), { id: "fim", type: "end" }], edges: [{ id: "e", from: "a", to: "fim" }] });
    expect([...revisitableAgents(approval)]).toEqual(["a"]);
  });

  it("a segunda visita continua a sessão e recebe só o que voltou, sem repetir a tarefa", async () => {
    const seen: AgentRunRequest[] = [];
    let rev = 0;
    const runner = {
      run: async (req: AgentRunRequest): Promise<AgentRunResult> => {
        seen.push(req);
        const id = req.node.id;
        const output = id === "rev" ? { approved: ++rev > 1, nota: "faltou o teste" } : { text: `${id} feito` };
        return { output, text: JSON.stringify(output), costUsd: 0, sessionId: `s-${id}` };
      },
    };
    const res = await runGraph({ graph, task: "TAREFA LONGA", cwd: "/repo", runner });
    expect(res.status).toBe("completed");
    const devs = seen.filter((r) => r.node.id === "dev");
    expect(devs).toHaveLength(2);
    // 1ª visita: sessão nova (para poder continuar), pedido completo
    expect(devs[0]!.session).toEqual({});
    expect(devs[0]!.prompt).toContain("TAREFA LONGA");
    // 2ª visita: continua a sessão, só com o que o revisor devolveu
    expect(devs[1]!.session).toEqual({ resume: "s-dev" });
    expect(devs[1]!.prompt).not.toContain("TAREFA LONGA");
    expect(devs[1]!.prompt).toContain("faltou o teste");
    // A etapa fora do laço segue sem sessão
    expect(seen.find((r) => r.node.id === "doc")!.session).toBeUndefined();
  });

  it("se a sessão anterior não abre, a etapa roda do zero com o pedido completo", async () => {
    const seen: AgentRunRequest[] = [];
    const events: RunEvent[] = [];
    let rev = 0;
    const runner = {
      run: async (req: AgentRunRequest): Promise<AgentRunResult> => {
        seen.push(req);
        if (req.session?.resume) throw new Error("No conversation found with session ID");
        const output = req.node.id === "rev" ? { approved: ++rev > 1 } : { text: "ok" };
        return { output, text: "ok", costUsd: 0, sessionId: `s-${req.node.id}` };
      },
    };
    const res = await runGraph({ graph, task: "TAREFA", cwd: "/repo", runner, sink: { emit: (e: RunEvent) => void events.push(e) } });
    expect(res.status).toBe("completed");
    const devs = seen.filter((r) => r.node.id === "dev");
    expect(devs.map((r) => r.session)).toEqual([{}, { resume: "s-dev" }, {}]);
    expect(devs[2]!.prompt).toContain("TAREFA");
    expect(events.some((e) => e.type === "node.progress" && /do zero/.test(e.text))).toBe(true);
  });
});
