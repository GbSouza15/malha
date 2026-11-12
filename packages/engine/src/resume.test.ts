import { describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import { reconstructRunState } from "./replay.js";
import { runGraph } from "./executor.js";
import type { AgentRunRequest, AgentRunResult, AgentRunner, NodeChanges, RunEvent, WorkspaceTracker } from "./types.js";

const agent = (id: string) => ({ id, type: "agent", role: id, systemPrompt: `Você é ${id}.` });

function graph(limits: Record<string, unknown> = {}) {
  return parseGraph({
    version: 1,
    id: "dev-review",
    name: "Dev e revisão",
    entry: "dev",
    limits,
    nodes: [agent("dev"), agent("rev"), { id: "fim", type: "end" }],
    edges: [
      { id: "a", from: "dev", to: "rev" },
      { id: "b", from: "rev", to: "dev", condition: { path: "approved", equals: false } },
      { id: "c", from: "rev", to: "fim", condition: { path: "approved", equals: true } },
    ],
  });
}

/** Cada nó consome uma fila; `Error` na fila simula falha; `"hang"` fica esperando o cancelamento. */
class Scripted implements AgentRunner {
  readonly calls: string[] = [];
  constructor(private script: Record<string, Array<unknown>>) {}
  async run(req: AgentRunRequest): Promise<AgentRunResult> {
    this.calls.push(req.node.id);
    const next = this.script[req.node.id]?.shift();
    if (next === "hang") {
      await new Promise((_, reject) => req.signal?.addEventListener("abort", () => reject(new Error("abortado"))));
    }
    if (next instanceof Error) throw next;
    if (next === undefined) throw new Error(`sem resposta para "${req.node.id}"`);
    req.onProgress?.({ kind: "text", text: `falando como ${req.node.id}` });
    return { output: next, text: "", costUsd: 0.1 };
  }
}

const collect = () => {
  const events: RunEvent[] = [];
  return { events, sink: { emit: (e: RunEvent) => void events.push(e) } };
};

describe("progresso por nó", () => {
  it("grava node.progress em ordem, antes do node.finished do mesmo nó", async () => {
    const { events, sink } = collect();
    await runGraph({ graph: graph(), task: "t", cwd: ".", sink, runner: new Scripted({ dev: [{}], rev: [{ approved: true }] }) });
    const types = events.map((e) => e.type);
    const iStart = types.indexOf("node.started");
    const iProg = types.indexOf("node.progress");
    const iFin = types.indexOf("node.finished");
    expect(iStart).toBeLessThan(iProg);
    expect(iProg).toBeLessThan(iFin);
    expect(events[iProg]).toMatchObject({ nodeId: "dev", visit: 1, kind: "text", text: "falando como dev" });
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
  });
});

describe("mudanças por nó (workspace)", () => {
  const changes: NodeChanges = {
    files: [{ path: "a.js", additions: 2, deletions: 1, binary: false }],
    additions: 2,
    deletions: 1,
    patch: "diff --git a/a.js b/a.js",
    truncated: false,
  };

  it("anexa as mudanças aos nós agente/comando e ignora os demais", async () => {
    let n = 0;
    const workspace: WorkspaceTracker = {
      snapshot: async () => `tree-${n++}`,
      diff: async () => changes,
    };
    const { events, sink } = collect();
    await runGraph({
      graph: graph(),
      task: "t",
      cwd: ".",
      sink,
      workspace,
      runner: new Scripted({ dev: [{}], rev: [{ approved: true }] }),
    });
    const finished = events.filter((e) => e.type === "node.finished");
    expect(finished.map((e) => (e.type === "node.finished" ? e.changes !== undefined : null))).toEqual([true, true, false]); // dev, rev, fim
  });

  it("segue sem mudanças quando não é repositório (snapshot null) ou o git falha", async () => {
    const { events, sink } = collect();
    const workspace: WorkspaceTracker = {
      snapshot: async () => {
        throw new Error("git sumiu");
      },
      diff: async () => changes,
    };
    const res = await runGraph({
      graph: graph(),
      task: "t",
      cwd: ".",
      sink,
      workspace,
      runner: new Scripted({ dev: [{}], rev: [{ approved: true }] }),
    });
    expect(res.status).toBe("completed");
    expect(events.some((e) => e.type === "node.finished" && e.changes)).toBe(false);
  });
});

describe("retomar", () => {
  it("retoma um nó que falhou, reaproveitando saídas, custo e visitas", async () => {
    const g = graph();
    const first = collect();
    const r1 = await runGraph({
      graph: g,
      task: "tarefa",
      cwd: "/proj",
      sink: first.sink,
      runner: new Scripted({ dev: [{ v: 1 }], rev: [new Error("claude caiu")] }),
    });
    expect(r1).toMatchObject({ status: "failed", reason: "node_error" });

    const check = reconstructRunState(g, first.events);
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(check.state).toMatchObject({
      runId: r1.runId,
      task: "tarefa",
      cwd: "/proj",
      currentNodeId: "rev",
      prevId: "dev",
      prevOutput: { v: 1 },
      costUsd: 0.1,
    });
    expect(check.state.visits).toEqual({ dev: 1, rev: 0 }); // a visita que falhou não conta

    const second = collect();
    const runner = new Scripted({ rev: [{ approved: true }] });
    const r2 = await runGraph({ graph: g, task: check.state.task, cwd: check.state.cwd, sink: second.sink, runner, resume: check.state, runId: check.state.runId });

    expect(r2.status).toBe("completed");
    expect(r2.runId).toBe(r1.runId);
    expect(runner.calls).toEqual(["rev"]); // o dev NÃO rodou de novo
    expect(r2.costUsd).toBeCloseTo(0.2); // 0.1 de antes + 0.1 do rev
    expect(second.events[0]).toMatchObject({ type: "run.resumed", fromNode: "rev", seq: check.state.lastSeq + 1 });
    expect(second.events.some((e) => e.type === "run.started")).toBe(false);
    // o rev recebeu a saída do dev como contexto
    expect(r2.outputs.dev).toEqual({ v: 1 });
  });

  it("retoma uma run cancelada no meio de um nó, refazendo esse nó", async () => {
    const g = graph();
    const ac = new AbortController();
    const first = collect();
    const p = runGraph({
      graph: g,
      task: "t",
      cwd: ".",
      sink: first.sink,
      signal: ac.signal,
      runner: new Scripted({ dev: [{}], rev: ["hang"] }),
    });
    await new Promise((r) => setTimeout(r, 30));
    ac.abort();
    expect((await p).status).toBe("cancelled");

    const check = reconstructRunState(g, first.events);
    expect(check.ok && check.state.currentNodeId).toBe("rev");

    const second = collect();
    const r2 = await runGraph({
      graph: g,
      task: "t",
      cwd: ".",
      sink: second.sink,
      runner: new Scripted({ rev: [{ approved: true }] }),
      resume: check.ok ? check.state : undefined,
      runId: check.ok ? check.state.runId : undefined,
    });
    expect(r2.status).toBe("completed");
  });

  it("depois de estourar o limite de visitas, retomar com o limite maior continua do ponto certo", async () => {
    const g = graph({ maxVisitsPerNode: 1 });
    const first = collect();
    const r1 = await runGraph({
      graph: g,
      task: "t",
      cwd: ".",
      sink: first.sink,
      runner: new Scripted({ dev: [{}, {}], rev: [{ approved: false }] }),
    });
    expect(r1.reason).toBe("visit_limit");

    // Com o mesmo limite, retomar falha de novo no mesmo ponto…
    const same = reconstructRunState(g, first.events);
    expect(same.ok && same.state.currentNodeId).toBe("dev");
    const r2 = await runGraph({ graph: g, task: "t", cwd: ".", runner: new Scripted({ dev: [{}] }), resume: same.ok ? same.state : undefined });
    expect(r2.reason).toBe("visit_limit");

    // …e com o limite aumentado segue em frente.
    const bigger = graph({ maxVisitsPerNode: 3 });
    const state = reconstructRunState(bigger, first.events);
    const r3 = await runGraph({
      graph: bigger,
      task: "t",
      cwd: ".",
      runner: new Scripted({ dev: [{}], rev: [{ approved: true }] }),
      resume: state.ok ? state.state : undefined,
    });
    expect(r3.status).toBe("completed");
  });

  it("um gate reprovado volta a perguntar ao retomar", async () => {
    const g = parseGraph({
      version: 1,
      id: "g",
      name: "g",
      entry: "dev",
      nodes: [agent("dev"), { id: "ok", type: "gate" }, { id: "fim", type: "end" }],
      edges: [
        { id: "a", from: "dev", to: "ok" },
        { id: "b", from: "ok", to: "fim", condition: { path: "approved", equals: true } },
      ],
    });
    const first = collect();
    const r1 = await runGraph({
      graph: g,
      task: "t",
      cwd: ".",
      sink: first.sink,
      runner: new Scripted({ dev: [{}] }),
      gate: async () => ({ approved: false }),
    });
    expect(r1.reason).toBe("gate_rejected");

    const check = reconstructRunState(g, first.events);
    expect(check.ok && check.state.currentNodeId).toBe("ok");
    const runner = new Scripted({});
    const r2 = await runGraph({
      graph: g,
      task: "t",
      cwd: ".",
      runner,
      gate: async () => ({ approved: true }),
      resume: check.ok ? check.state : undefined,
    });
    expect(r2.status).toBe("completed");
    expect(runner.calls).toEqual([]); // o dev não rodou de novo
  });

  it("recusa retomar run concluída, run que terminou num nó de fim ou nó removido do pipeline", async () => {
    const g = graph();
    const done = collect();
    await runGraph({ graph: g, task: "t", cwd: ".", sink: done.sink, runner: new Scripted({ dev: [{}], rev: [{ approved: true }] }) });
    expect(reconstructRunState(g, done.events)).toMatchObject({ ok: false, reason: expect.stringContaining("sucesso") });

    const failEnd = parseGraph({
      version: 1,
      id: "f",
      name: "f",
      entry: "dev",
      nodes: [agent("dev"), { id: "x", type: "end", outcome: "failure" }],
      edges: [{ id: "a", from: "dev", to: "x" }],
    });
    const ev = collect();
    await runGraph({ graph: failEnd, task: "t", cwd: ".", sink: ev.sink, runner: new Scripted({ dev: [{}] }) });
    expect(reconstructRunState(failEnd, ev.events)).toMatchObject({ ok: false, reason: expect.stringContaining("nó de fim") });

    const crashed = collect();
    await runGraph({ graph: g, task: "t", cwd: ".", sink: crashed.sink, runner: new Scripted({ dev: [{}], rev: [new Error("x")] }) });
    const withoutRev = parseGraph({ ...g, nodes: g.nodes.filter((n) => n.id !== "rev"), edges: [] });
    expect(reconstructRunState(withoutRev, crashed.events)).toMatchObject({ ok: false, reason: expect.stringContaining("não existe mais") });
  });

  it("uma run sem run.finished (app fechou no meio) também pode ser retomada", async () => {
    const g = graph();
    const { events, sink } = collect();
    await runGraph({ graph: g, task: "t", cwd: ".", sink, runner: new Scripted({ dev: [{}], rev: [{ approved: false }, { approved: true }], }) , });
    // simula queda: corta tudo a partir do 2º node.started do dev
    const cut = events.findIndex((e, i) => e.type === "node.started" && e.nodeId === "dev" && i > 0 && e.visit === 2);
    const check = reconstructRunState(g, events.slice(0, cut + 1));
    expect(check.ok && check.state.currentNodeId).toBe("dev");
    expect(check.ok && check.state.visits.dev).toBe(1);
  });
});
