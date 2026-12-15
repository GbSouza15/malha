import { describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import { runGraph } from "./executor.js";
import type { AgentRunRequest, AgentRunResult, AgentRunner, RunEvent } from "./types.js";

/** Runner de teste: cada nó (por id) consome uma fila de respostas roteirizadas. */
class ScriptedRunner implements AgentRunner {
  readonly requests: AgentRunRequest[] = [];
  constructor(
    private script: Record<string, Array<unknown | Error>>,
    private costPerCall = 0.1,
  ) {}
  async run(req: AgentRunRequest): Promise<AgentRunResult> {
    this.requests.push(req);
    const queue = this.script[req.node.id];
    const next = queue?.shift();
    if (next === undefined) throw new Error(`sem resposta roteirizada para "${req.node.id}"`);
    if (next instanceof Error) throw next;
    return { output: next, text: JSON.stringify(next), costUsd: this.costPerCall };
  }
}

const agent = (id: string) => ({ id, type: "agent", role: id, systemPrompt: `Você é ${id}.` });

function devReviewGraph(limits: Record<string, unknown> = {}) {
  return parseGraph({
    version: 1,
    id: "dev-review",
    name: "Dev e revisão",
    entry: "dev",
    limits,
    nodes: [agent("dev"), agent("rev"), { id: "fim", type: "end" }],
    edges: [
      { id: "dev-rev", from: "dev", to: "rev" },
      { id: "rev-dev", from: "rev", to: "dev", condition: { path: "approved", equals: false } },
      { id: "rev-fim", from: "rev", to: "fim", condition: { path: "approved", equals: true } },
    ],
  });
}

function collector() {
  const events: RunEvent[] = [];
  return { events, sink: { emit: (e: RunEvent) => void events.push(e) } };
}

describe("runGraph", () => {
  it("itera dev ⇄ revisor até aprovar e soma o custo", async () => {
    const runner = new ScriptedRunner({
      dev: [{ text: "v1" }, { text: "v2" }, { text: "v3" }],
      rev: [{ approved: false }, { approved: false }, { approved: true }],
    });
    const { events, sink } = collector();

    const res = await runGraph({ graph: devReviewGraph(), task: "faça X", cwd: ".", runner, sink });

    expect(res.status).toBe("completed");
    expect(res.visits).toEqual({ dev: 3, rev: 3, fim: 1 });
    expect(res.costUsd).toBeCloseTo(0.6);
    expect(events[0]?.type).toBe("run.started");
    expect(events.at(-1)).toMatchObject({ type: "run.finished", status: "completed" });
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
  });

  it("entrega a tarefa e a saída do nó anterior ao próximo agente", async () => {
    const runner = new ScriptedRunner({
      dev: [{ text: "v1" }, { text: "v2" }],
      rev: [{ approved: false, issues: ["falta teste"] }, { approved: true }],
    });
    await runGraph({ graph: devReviewGraph(), task: "faça X", cwd: ".", runner });

    const devCalls = runner.requests.filter((r) => r.node.id === "dev");
    expect(devCalls[0]?.prompt).toContain("faça X");
    expect(devCalls[0]?.prompt).not.toContain("Saída do nó anterior");
    expect(devCalls[1]?.prompt).toContain("falta teste");
  });

  it("falha com visit_limit quando o loop não converge", async () => {
    const runner = new ScriptedRunner({
      dev: Array.from({ length: 10 }, () => ({})),
      rev: Array.from({ length: 10 }, () => ({ approved: false })),
    });
    const res = await runGraph({
      graph: devReviewGraph({ maxVisitsPerNode: 2 }),
      task: "t",
      cwd: ".",
      runner,
    });
    expect(res.status).toBe("failed");
    expect(res.reason).toBe("visit_limit");
    expect(res.visits.dev).toBe(3); // a 3ª visita é a que estoura o limite
    expect(runner.requests).toHaveLength(4);
  });

  it("ids como __proto__ e constructor também contam visitas (o limite vale mesmo sem passar pelo schema)", async () => {
    // O schema recusa esses ids; aqui o grafo é montado por fora, como se viesse de um arquivo antigo.
    const g = devReviewGraph({ maxVisitsPerNode: 2 });
    const rename: Record<string, string> = { dev: "constructor", rev: "__proto__" };
    const graph = {
      ...g,
      entry: rename[g.entry] ?? g.entry,
      nodes: g.nodes.map((n) => ({ ...n, id: rename[n.id] ?? n.id })),
      edges: g.edges.map((e) => ({ ...e, from: rename[e.from] ?? e.from, to: rename[e.to] ?? e.to })),
    } as typeof g;
    const runner = new ScriptedRunner({
      ["constructor"]: Array.from({ length: 10 }, () => ({})),
      ["__proto__"]: Array.from({ length: 10 }, () => ({ approved: false })),
    });
    const res = await runGraph({ graph, task: "t", cwd: ".", runner });
    expect(res.reason).toBe("visit_limit");
    expect(Object.getOwnPropertyDescriptor(res.visits, "constructor")?.value).toBe(3);
    expect(Object.getOwnPropertyDescriptor(res.visits, "__proto__")?.value).toBe(2);
    expect(runner.requests).toHaveLength(4);
    expect(({} as Record<string, unknown>)["approved"]).toBeUndefined(); // nada vazou para o Object.prototype
  });

  it("falha com budget_exceeded e informa o orçamento restante ao runner", async () => {
    const runner = new ScriptedRunner(
      {
        dev: Array.from({ length: 5 }, () => ({})),
        rev: Array.from({ length: 5 }, () => ({ approved: false })),
      },
      0.5,
    );
    const res = await runGraph({
      graph: devReviewGraph({ maxBudgetUsd: 1 }),
      task: "t",
      cwd: ".",
      runner,
    });
    expect(res.reason).toBe("budget_exceeded");
    expect(runner.requests[0]?.budgetRemainingUsd).toBe(1);
    expect(runner.requests[1]?.budgetRemainingUsd).toBeCloseTo(0.5);
  });

  it("falha com no_edge quando as arestas são condicionais e nenhuma casa", async () => {
    const runner = new ScriptedRunner({ dev: [{}], rev: [{ approved: "talvez" }] });
    const res = await runGraph({ graph: devReviewGraph(), task: "t", cwd: ".", runner });
    expect(res.reason).toBe("no_edge");
  });

  it("termina com end_failure quando o fluxo chega a um end de falha", async () => {
    const graph = parseGraph({
      version: 1,
      id: "f",
      name: "f",
      entry: "dev",
      nodes: [agent("dev"), { id: "abortar", type: "end", outcome: "failure" }],
      edges: [{ id: "a", from: "dev", to: "abortar" }],
    });
    const res = await runGraph({ graph, task: "t", cwd: ".", runner: new ScriptedRunner({ dev: [{}] }) });
    expect(res).toMatchObject({ status: "failed", reason: "end_failure" });
  });

  it("falha com node_error e registra node.failed quando o runner lança", async () => {
    const runner = new ScriptedRunner({ dev: [new Error("claude caiu")] });
    const { events, sink } = collector();
    const res = await runGraph({ graph: devReviewGraph(), task: "t", cwd: ".", runner, sink });
    expect(res).toMatchObject({ status: "failed", reason: "node_error" });
    expect(res.message).toContain("claude caiu");
    expect(events.some((e) => e.type === "node.failed")).toBe(true);
  });

  it("roteia pelo resultado de um nó command (testes falham → volta ao dev)", async () => {
    const graph = parseGraph({
      version: 1,
      id: "dev-test",
      name: "Dev e testes",
      entry: "dev",
      nodes: [
        agent("dev"),
        { id: "test", type: "command", command: 'node -e "process.exit(0)"' },
        { id: "fim", type: "end" },
      ],
      edges: [
        { id: "a", from: "dev", to: "test" },
        { id: "b", from: "test", to: "dev", condition: { path: "ok", equals: false } },
        { id: "c", from: "test", to: "fim", condition: { path: "ok", equals: true } },
      ],
    });
    const runner = new ScriptedRunner({ dev: [{}] });
    const ok = await runGraph({ graph, task: "t", cwd: ".", runner });
    expect(ok.status).toBe("completed");
    expect(ok.outputs.test).toMatchObject({ ok: true, exitCode: 0 });

    const failing = parseGraph({
      ...graph,
      nodes: [graph.nodes[0], { id: "test", type: "command", command: 'node -e "process.exit(3)"' }, graph.nodes[2]],
    });
    const runner2 = new ScriptedRunner({ dev: [{}, {}] });
    const res = await runGraph({ graph: { ...failing, limits: { maxVisitsPerNode: 2 } }, task: "t", cwd: ".", runner: runner2 });
    expect(res.reason).toBe("visit_limit");
    expect(res.outputs.test).toMatchObject({ ok: false, exitCode: 3 });
  });

  describe("gate", () => {
    const gateGraph = parseGraph({
      version: 1,
      id: "g",
      name: "g",
      entry: "dev",
      nodes: [agent("dev"), { id: "ok?", type: "gate", prompt: "Pode mergear?" }],
      edges: [{ id: "a", from: "dev", to: "ok?" }],
    });

    it("segue quando aprovado, entregando a saída do dev como contexto", async () => {
      const seen: unknown[] = [];
      const res = await runGraph({
        graph: gateGraph,
        task: "t",
        cwd: ".",
        runner: new ScriptedRunner({ dev: [{ resumo: "pronto" }] }),
        gate: async (req) => {
          seen.push(req.context);
          return { approved: true };
        },
      });
      expect(res.status).toBe("completed");
      expect(seen).toEqual([{ resumo: "pronto" }]);
    });

    it("quem vem depois da aprovação recebe a decisão e o que foi aprovado", async () => {
      const prompts: string[] = [];
      const graph = parseGraph({
        version: 1,
        id: "g2",
        name: "g2",
        entry: "dev",
        nodes: [agent("dev"), { id: "ok?", type: "gate" }, agent("depois")],
        edges: [
          { id: "a", from: "dev", to: "ok?" },
          { id: "b", from: "ok?", to: "depois" },
        ],
      });
      const runner = new ScriptedRunner({ dev: [{ frase: "uma loja de teste" }], depois: [{ ok: true }] });
      const run = runner.run.bind(runner);
      runner.run = (req) => {
        prompts.push(req.prompt);
        return run(req);
      };
      const res = await runGraph({ graph, task: "t", cwd: ".", runner, gate: async () => ({ approved: true, comment: "pode" }) });
      expect(res.status).toBe("completed");
      expect(prompts[1]).toContain("uma loja de teste");
      expect(prompts[1]).toContain("pode");
    });

    it("falha com gate_rejected quando o humano reprova", async () => {
      const res = await runGraph({
        graph: gateGraph,
        task: "t",
        cwd: ".",
        runner: new ScriptedRunner({ dev: [{}] }),
        gate: async () => ({ approved: false, comment: "não" }),
      });
      expect(res).toMatchObject({ status: "failed", reason: "gate_rejected" });
    });

    it("falha com node_error se não há GateHandler", async () => {
      const res = await runGraph({
        graph: gateGraph,
        task: "t",
        cwd: ".",
        runner: new ScriptedRunner({ dev: [{}] }),
      });
      expect(res.reason).toBe("node_error");
    });
  });

  it("devolve cancelled quando o sinal é abortado", async () => {
    const ac = new AbortController();
    const runner: AgentRunner = {
      async run() {
        ac.abort();
        throw new Error("abortado");
      },
    };
    const res = await runGraph({ graph: devReviewGraph(), task: "t", cwd: ".", runner, signal: ac.signal });
    expect(res.status).toBe("cancelled");
  });
});
