import { describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import { reconstructRunState } from "./replay.js";
import { runGraph } from "./executor.js";
import type {
  AgentRunRequest,
  AgentRunResult,
  AgentRunner,
  BranchIsolation,
  BranchWorkspace,
  MergeResult,
  RunEvent,
} from "./types.js";

const agent = (id: string) => ({ id, type: "agent", role: id, systemPrompt: `Você é ${id}.` });

/** fork → a ∥ b → join → fim. Extras (nós/arestas) podem ser acrescentados. */
function parallelGraph(extra: { nodes?: unknown[]; edges?: unknown[]; fork?: Record<string, unknown>; limits?: Record<string, unknown> } = {}) {
  return parseGraph({
    version: 1,
    id: "paralelo",
    name: "paralelo",
    entry: "f",
    limits: extra.limits ?? {},
    nodes: [{ id: "f", type: "fork", ...extra.fork }, agent("a"), agent("b"), { id: "j", type: "join" }, { id: "fim", type: "end" }, ...(extra.nodes ?? [])],
    edges: [
      { id: "f-a", from: "f", to: "a" },
      { id: "f-b", from: "f", to: "b" },
      { id: "a-j", from: "a", to: "j" },
      { id: "b-j", from: "b", to: "j" },
      ...(extra.edges ?? [{ id: "j-fim", from: "j", to: "fim" }]),
    ],
  });
}

type Behavior = (req: AgentRunRequest) => Promise<unknown> | unknown;

/** Cada nó roda um comportamento; registra quando começou e terminou, e a pasta usada. */
class Fake implements AgentRunner {
  readonly log: Array<{ id: string; cwd: string; start: number; end: number }> = [];
  constructor(private behaviors: Record<string, Behavior>, private delayMs = 40) {}
  async run(req: AgentRunRequest): Promise<AgentRunResult> {
    const entry = { id: req.node.id, cwd: req.cwd, start: Date.now(), end: 0 };
    this.log.push(entry);
    try {
      await new Promise((r, rej) => {
        const t = setTimeout(r, this.delayMs);
        req.signal?.addEventListener("abort", () => (clearTimeout(t), rej(new Error("abortado"))), { once: true });
      });
      const b = this.behaviors[req.node.id];
      const output = b ? await b(req) : { ok: true };
      req.onProgress?.({ kind: "text", text: `${req.node.id} trabalhando` });
      return { output, text: "", costUsd: 0.1 };
    } finally {
      entry.end = Date.now();
    }
  }
}

const collect = () => {
  const events: RunEvent[] = [];
  return { events, sink: { emit: (e: RunEvent) => void events.push(e) } };
};

const byType = (events: RunEvent[], type: RunEvent["type"]) => events.filter((e) => e.type === type);
const finishedOutput = (events: RunEvent[], nodeId: string) => {
  const e = events.findLast((x) => x.type === "node.finished" && x.nodeId === nodeId);
  return e && e.type === "node.finished" ? e.output : undefined;
};

/** Isolamento falso: registra as chamadas e permite simular conflito de merge. */
class FakeIsolation implements BranchIsolation {
  readonly calls: string[] = [];
  conflictOn = new Set<string>();
  async commit(cwd: string, message: string) {
    this.calls.push(`commit ${cwd} | ${message}`);
  }
  async create(parentCwd: string, name: string): Promise<BranchWorkspace> {
    const ws = { cwd: `${parentCwd}/wt-${name}`, ref: `br/${name}` };
    this.calls.push(`create ${name}`);
    return ws;
  }
  async merge(parentCwd: string, ref: string): Promise<MergeResult> {
    this.calls.push(`merge ${ref} -> ${parentCwd}`);
    return this.conflictOn.has(ref) ? { ok: false, conflicts: ["x.txt"], message: "conflito" } : { ok: true, conflicts: [] };
  }
  async remove(b: BranchWorkspace) {
    this.calls.push(`remove ${b.ref}`);
  }
}

describe("fork e join", () => {
  it("roda os ramos de verdade em paralelo e entrega os resultados no join", async () => {
    const { events, sink } = collect();
    const runner = new Fake({ a: () => ({ v: "A" }), b: () => ({ v: "B" }) }, 80);
    const res = await runGraph({ graph: parallelGraph(), task: "t", cwd: "/p", sink, runner });

    expect(res.status).toBe("completed");
    const a = runner.log.find((l) => l.id === "a")!;
    const b = runner.log.find((l) => l.id === "b")!;
    expect(Math.max(a.start, b.start)).toBeLessThan(Math.min(a.end, b.end)); // intervalos se sobrepõem
    expect(finishedOutput(events, "j")).toEqual({ ok: true, results: { a: { v: "A" }, b: { v: "B" } }, failed: {}, conflicts: [] });
    expect(res.costUsd).toBeCloseTo(0.2);
  });

  it("emite os eventos de paralelismo em ordem coerente e marca o ramo em cada evento", async () => {
    const { events, sink } = collect();
    await runGraph({ graph: parallelGraph(), task: "t", cwd: "/p", sink, runner: new Fake({}) });

    const types = events.map((e) => e.type);
    expect(types.indexOf("fork.started")).toBeLessThan(types.indexOf("node.started", types.indexOf("fork.started") + 1));
    expect(byType(events, "join.arrived")).toHaveLength(2);
    expect(types.indexOf("join.released")).toBeGreaterThan(types.lastIndexOf("join.arrived"));
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));

    const fork = events.find((e) => e.type === "fork.started");
    expect(fork && fork.type === "fork.started" && fork.branches.map((b) => b.to)).toEqual(["a", "b"]);
    const aStarted = events.find((e) => e.type === "node.started" && e.nodeId === "a")!;
    expect(aStarted.branch).toMatch(/^f#1:/);
    const jStarted = events.find((e) => e.type === "node.started" && e.nodeId === "j")!;
    expect(jStarted.branch).toBeUndefined(); // o join volta para a linha principal
  });

  it("isola a falha de um ramo: o irmão termina e o join recebe a falha como dado", async () => {
    const { events, sink } = collect();
    const runner = new Fake({
      a: () => ({ v: "A" }),
      b: () => {
        throw new Error("b quebrou");
      },
    });
    const res = await runGraph({ graph: parallelGraph(), task: "t", cwd: "/p", sink, runner });

    expect(res.status).toBe("completed"); // a falha foi absorvida pelo join
    const out = finishedOutput(events, "j") as { ok: boolean; results: object; failed: Record<string, { reason: string; message: string }> };
    expect(out.ok).toBe(false);
    expect(out.results).toEqual({ a: { v: "A" } });
    expect(out.failed.b).toMatchObject({ reason: "node_error" });
    expect(out.failed.b!.message).toContain("b quebrou");
    expect(byType(events, "branch.failed")).toHaveLength(1);
  });

  it("depois do join, roteia pelo resultado (ok / falha de ramo)", async () => {
    const graph = parallelGraph({
      nodes: [agent("conserta")],
      edges: [
        { id: "j-fim", from: "j", to: "fim", condition: { path: "ok", equals: true } },
        { id: "j-fix", from: "j", to: "conserta", condition: { path: "ok", equals: false } },
        { id: "fix-fim", from: "conserta", to: "fim" },
      ],
    });
    const runner = new Fake({
      b: () => {
        throw new Error("x");
      },
    });
    const res = await runGraph({ graph, task: "t", cwd: "/p", runner });
    expect(res.status).toBe("completed");
    expect(runner.log.map((l) => l.id)).toContain("conserta");
  });

  it("falha a run quando TODOS os ramos falham (branch_failed)", async () => {
    const boom = () => {
      throw new Error("falhou");
    };
    const res = await runGraph({ graph: parallelGraph(), task: "t", cwd: "/p", runner: new Fake({ a: boom, b: boom }) });
    expect(res).toMatchObject({ status: "failed", reason: "branch_failed" });
    expect(res.message).toContain("a: ");
  });

  it("um ramo que termina num nó de fim (sem chegar ao join) não impede o join dos outros", async () => {
    const graph = parseGraph({
      version: 1,
      id: "g",
      name: "g",
      entry: "f",
      nodes: [{ id: "f", type: "fork" }, agent("a"), agent("b"), { id: "pare", type: "end" }, { id: "j", type: "join" }, { id: "fim", type: "end" }],
      edges: [
        { id: "1", from: "f", to: "a" },
        { id: "2", from: "f", to: "b" },
        { id: "3", from: "a", to: "j" },
        { id: "4", from: "b", to: "pare" },
        { id: "5", from: "j", to: "fim" },
      ],
    });
    const { events, sink } = collect();
    const res = await runGraph({ graph, task: "t", cwd: "/p", sink, runner: new Fake({}) });
    expect(res.status).toBe("completed");
    expect(byType(events, "branch.ended")).toHaveLength(1);
    expect((finishedOutput(events, "j") as { results: object }).results).toEqual({ a: { ok: true } });
  });

  it("forks aninhados: o join interno libera o ramo externo, que chega ao join externo", async () => {
    const graph = parseGraph({
      version: 1,
      id: "g",
      name: "g",
      entry: "f1",
      nodes: [
        { id: "f1", type: "fork" },
        agent("x"),
        { id: "f2", type: "fork" },
        agent("y1"),
        agent("y2"),
        { id: "j2", type: "join" },
        { id: "j1", type: "join" },
        { id: "fim", type: "end" },
      ],
      edges: [
        { id: "1", from: "f1", to: "x" },
        { id: "2", from: "f1", to: "f2" },
        { id: "3", from: "f2", to: "y1" },
        { id: "4", from: "f2", to: "y2" },
        { id: "5", from: "y1", to: "j2" },
        { id: "6", from: "y2", to: "j2" },
        { id: "7", from: "j2", to: "j1" },
        { id: "8", from: "x", to: "j1" },
        { id: "9", from: "j1", to: "fim" },
      ],
    });
    const { events, sink } = collect();
    const res = await runGraph({ graph, task: "t", cwd: "/p", sink, runner: new Fake({}) });
    expect(res.status).toBe("completed");
    const outer = finishedOutput(events, "j1") as { ok: boolean; results: Record<string, unknown> };
    expect(outer.ok).toBe(true);
    expect(Object.keys(outer.results).sort()).toEqual(["j2", "x"]);
    expect((outer.results.j2 as { ok: boolean }).ok).toBe(true);
  });

  it("limite de visitas dentro de um ramo é falha do ramo, não da run", async () => {
    // O ramo "a" fica em loop (a → a enquanto again=true, antes da saída para o join); "b" é normal.
    const graph = parseGraph({
      version: 1,
      id: "g",
      name: "g",
      entry: "f",
      limits: { maxVisitsPerNode: 2 },
      nodes: [{ id: "f", type: "fork" }, agent("a"), agent("b"), { id: "j", type: "join" }, { id: "fim", type: "end" }],
      edges: [
        { id: "1", from: "f", to: "a" },
        { id: "2", from: "f", to: "b" },
        { id: "3", from: "a", to: "a", condition: { path: "again", equals: true } },
        { id: "4", from: "a", to: "j" },
        { id: "5", from: "b", to: "j" },
        { id: "6", from: "j", to: "fim" },
      ],
    });
    const { events, sink } = collect();
    const runner = new Fake({ a: () => ({ again: true }) });
    const res = await runGraph({ graph, task: "t", cwd: "/p", sink, runner });

    expect(res.status).toBe("completed"); // o loop do ramo "a" estourou o limite, mas só ele caiu
    expect(runner.log.filter((l) => l.id === "a")).toHaveLength(2);
    const out = finishedOutput(events, "j") as { ok: boolean; results: object; failed: Record<string, { reason: string }> };
    expect(out.ok).toBe(false);
    expect(out.failed.a).toMatchObject({ reason: "visit_limit" });
    expect(out.results).toEqual({ b: { ok: true } });
  });

  it("cancelar com ramos rodando encerra tudo como cancelled", async () => {
    const ac = new AbortController();
    const runner = new Fake({}, 500);
    const p = runGraph({ graph: parallelGraph(), task: "t", cwd: "/p", runner, signal: ac.signal });
    await new Promise((r) => setTimeout(r, 60));
    ac.abort();
    const res = await p;
    expect(res.status).toBe("cancelled");
    expect(runner.log.every((l) => l.end > 0)).toBe(true);
  });

  it("uma falha na linha principal, depois do join, encerra a run", async () => {
    const graph = parallelGraph({
      nodes: [agent("depois")],
      edges: [
        { id: "j-d", from: "j", to: "depois" },
        { id: "d-fim", from: "depois", to: "fim" },
      ],
    });
    const res = await runGraph({
      graph,
      task: "t",
      cwd: "/p",
      runner: new Fake({
        depois: () => {
          throw new Error("pós-join");
        },
      }),
    });
    expect(res).toMatchObject({ status: "failed", reason: "node_error" });
  });
});

describe("isolamento por ramo (fork com isolate)", () => {
  it("cada ramo roda no seu worktree, é commitado, mesclado na ordem das arestas e removido", async () => {
    const iso = new FakeIsolation();
    const runner = new Fake({});
    const res = await runGraph({ graph: parallelGraph(), task: "t", cwd: "/run", runner, isolation: iso });

    expect(res.status).toBe("completed");
    expect(runner.log.find((l) => l.id === "a")!.cwd).toBe("/run/wt-f-1-a");
    expect(runner.log.find((l) => l.id === "b")!.cwd).toBe("/run/wt-f-1-b");

    const merges = iso.calls.filter((c) => c.startsWith("merge"));
    expect(merges).toEqual(["merge br/f-1-a -> /run", "merge br/f-1-b -> /run"]);
    expect(iso.calls.filter((c) => c.startsWith("remove")).sort()).toEqual(["remove br/f-1-a", "remove br/f-1-b"]);
    // commit antes de criar os worktrees (os ramos partem do que já foi feito) e um commit por nó agente
    expect(iso.calls[0]).toContain("antes do fork f");
    expect(iso.calls.some((c) => c.includes("| malha: a"))).toBe(true);
  });

  it("conflito de merge vira dado no join: o ramo fica fora de results e a run segue", async () => {
    const iso = new FakeIsolation();
    iso.conflictOn.add("br/f-1-b");
    const { events, sink } = collect();
    const res = await runGraph({ graph: parallelGraph(), task: "t", cwd: "/run", sink, runner: new Fake({}), isolation: iso });

    expect(res.status).toBe("completed");
    const out = finishedOutput(events, "j") as { ok: boolean; results: object; failed: Record<string, { reason: string }>; conflicts: unknown[] };
    expect(out.ok).toBe(false);
    expect(out.results).toEqual({ a: { ok: true } });
    expect(out.failed.b).toMatchObject({ reason: "merge_conflict" });
    expect(out.conflicts).toEqual([{ branch: "b", files: ["x.txt"] }]);
    expect(iso.calls.filter((c) => c.startsWith("remove"))).toHaveLength(2); // limpa mesmo com conflito
  });

  it("isolate: false mantém os ramos na mesma pasta, sem criar worktrees", async () => {
    const iso = new FakeIsolation();
    const runner = new Fake({});
    await runGraph({ graph: parallelGraph({ fork: { isolate: false } }), task: "t", cwd: "/run", runner, isolation: iso });
    expect(runner.log.every((l) => l.cwd === "/run")).toBe(true);
    expect(iso.calls.some((c) => c.startsWith("create") || c.startsWith("merge"))).toBe(false);
  });

  it("sem provedor de isolamento, os ramos dividem a pasta", async () => {
    const runner = new Fake({});
    await runGraph({ graph: parallelGraph(), task: "t", cwd: "/run", runner });
    expect(runner.log.every((l) => l.cwd === "/run")).toBe(true);
  });

  it("falha ao criar o worktree de um ramo falha o fork (isolation_error) e limpa o que já criou", async () => {
    const iso = new FakeIsolation();
    const original = iso.create.bind(iso);
    let n = 0;
    iso.create = async (p, name) => {
      if (++n === 2) throw new Error("disco cheio");
      return original(p, name);
    };
    const res = await runGraph({ graph: parallelGraph(), task: "t", cwd: "/run", runner: new Fake({}), isolation: iso });
    expect(res).toMatchObject({ status: "failed", reason: "isolation_error" });
    expect(res.message).toContain("disco cheio");
    expect(iso.calls.filter((c) => c.startsWith("remove"))).toEqual(["remove br/f-1-a"]);
  });
});

describe("retomar com ramos", () => {
  it("retoma só o ramo interrompido: o que já chegou ao join é reaproveitado", async () => {
    const graph = parallelGraph();
    const first = collect();
    const ac = new AbortController();
    const runner1 = new Fake({
      // fica pendurado até cancelar (como um agente real, respeita o sinal)
      b: (req) => new Promise((_, reject) => req.signal?.addEventListener("abort", () => reject(new Error("abortado")), { once: true })),
    });
    // a termina rápido; b nunca termina por conta própria
    const p = runGraph({ graph, task: "t", cwd: "/p", sink: first.sink, runner: runner1, signal: ac.signal });
    await new Promise((r) => setTimeout(r, 150));
    ac.abort();
    expect((await p).status).toBe("cancelled");

    const check = reconstructRunState(graph, first.events);
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(check.state.tokens.map((t) => t.current)).toEqual(["b"]);
    expect(check.state.groups).toHaveLength(1);
    expect(check.state.groups[0]!.arrived).toHaveProperty([check.state.groups[0]!.branches[0]!.id]);

    const second = collect();
    const runner2 = new Fake({ b: () => ({ v: "B2" }) });
    const res = await runGraph({ graph, task: "t", cwd: "/p", sink: second.sink, runner: runner2, resume: check.state, runId: check.state.runId });

    expect(res.status).toBe("completed");
    expect(runner2.log.map((l) => l.id)).toEqual(["b"]); // a NÃO rodou de novo
    const out = finishedOutput(second.events, "j") as { ok: boolean; results: Record<string, unknown> };
    expect(out.ok).toBe(true);
    expect(out.results).toEqual({ a: { ok: true }, b: { v: "B2" } });
    expect(second.events[0]).toMatchObject({ type: "run.resumed", seq: check.state.lastSeq + 1 });
  });

  it("retomar refaz os ramos que falharam quando nenhum chegou ao join", async () => {
    const graph = parallelGraph();
    const first = collect();
    const boom = () => {
      throw new Error("rede caiu");
    };
    const r1 = await runGraph({ graph, task: "t", cwd: "/p", sink: first.sink, runner: new Fake({ a: boom, b: boom }) });
    expect(r1.reason).toBe("branch_failed");

    const check = reconstructRunState(graph, first.events);
    if (!check.ok) throw new Error(check.reason);
    expect(check.state.tokens.map((t) => t.current).sort()).toEqual(["a", "b"]);

    const runner2 = new Fake({});
    const r2 = await runGraph({ graph, task: "t", cwd: "/p", runner: runner2, resume: check.state, runId: check.state.runId });
    expect(r2.status).toBe("completed");
    expect(runner2.log.map((l) => l.id).sort()).toEqual(["a", "b"]);
  });

  it("falha de ramo já absorvida por um join NÃO é refeita ao retomar", async () => {
    // a falha do b virou dado no join; depois a run caiu na linha principal.
    const graph = parallelGraph({
      nodes: [agent("depois")],
      edges: [
        { id: "j-d", from: "j", to: "depois" },
        { id: "d-fim", from: "depois", to: "fim" },
      ],
    });
    const first = collect();
    const r1 = await runGraph({
      graph,
      task: "t",
      cwd: "/p",
      sink: first.sink,
      runner: new Fake({
        b: () => {
          throw new Error("b");
        },
        depois: () => {
          throw new Error("depois");
        },
      }),
    });
    expect(r1.status).toBe("failed");

    const check = reconstructRunState(graph, first.events);
    if (!check.ok) throw new Error(check.reason);
    expect(check.state.tokens.map((t) => t.current)).toEqual(["depois"]);
    expect(check.state.groups).toHaveLength(0);

    const runner2 = new Fake({});
    const r2 = await runGraph({ graph, task: "t", cwd: "/p", runner: runner2, resume: check.state, runId: check.state.runId });
    expect(r2.status).toBe("completed");
    expect(runner2.log.map((l) => l.id)).toEqual(["depois"]);
  });

  it("run que caiu no meio do join (join.released sem node.finished) libera o join de novo", async () => {
    const graph = parallelGraph();
    const first = collect();
    await runGraph({ graph, task: "t", cwd: "/p", sink: first.sink, runner: new Fake({}) });
    // corta os eventos logo depois do node.started do join
    const cut = first.events.findIndex((e) => e.type === "node.started" && e.nodeId === "j");
    const check = reconstructRunState(graph, first.events.slice(0, cut + 1));
    if (!check.ok) throw new Error(check.reason);
    expect(check.state.tokens).toHaveLength(0);
    expect(check.state.groups).toHaveLength(1);
    expect(check.state.visits.j).toBe(0);

    const second = collect();
    const res = await runGraph({ graph, task: "t", cwd: "/p", sink: second.sink, runner: new Fake({}), resume: check.state, runId: check.state.runId });
    expect(res.status).toBe("completed");
    expect((finishedOutput(second.events, "j") as { ok: boolean }).ok).toBe(true);
  });

  it("run sem paralelismo continua descrita pelos campos simples (currentNodeId etc.)", async () => {
    const graph = parseGraph({
      version: 1,
      id: "g",
      name: "g",
      entry: "a",
      nodes: [agent("a"), agent("b")],
      edges: [{ id: "1", from: "a", to: "b" }],
    });
    const { events, sink } = collect();
    await runGraph({
      graph,
      task: "t",
      cwd: "/p",
      sink,
      runner: new Fake({
        b: () => {
          throw new Error("x");
        },
      }),
    });
    const check = reconstructRunState(graph, events);
    if (!check.ok) throw new Error(check.reason);
    expect(check.state).toMatchObject({ currentNodeId: "b", prevId: "a" });
    expect(check.state.tokens).toHaveLength(1);
  });
});
