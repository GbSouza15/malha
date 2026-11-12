import { describe, expect, it } from "vitest";
import type { RunEvent, RunEventBody, WorkspaceInfo } from "@malha/engine/types";
import { parseGraph } from "@malha/graph-schema";
import { edgeCaption, flowToGraphInput, graphToFlow, markBackEdges, newNodeSpec, validateGraph } from "./flow";
import { applyEvent, branchTargets, canResume, emptyView, viewFromEvents } from "./runview";

let seq = 0;
const ev = (body: RunEventBody, branch?: string): RunEvent =>
  ({ ...body, runId: "r1", seq: ++seq, ts: "2026-01-01T00:00:00.000Z", ...(branch ? { branch } : {}) }) as RunEvent;

const workspace: WorkspaceInfo = { kind: "worktree", repo: "C:/repo", path: "C:/wt/repo-r1", branch: "malha/run-r1", baseCommit: "abc" };

describe("worktree da run na visão", () => {
  const started = () => {
    seq = 0;
    return [ev({ type: "run.started", graphId: "g", task: "t", cwd: workspace.path, workspace }), ev({ type: "run.finished", status: "failed", reason: "node_error", costUsd: 0 })];
  };

  it("uma run isolada começa com o worktree ativo e pode ser retomada", () => {
    const v = viewFromEvents(started());
    expect(v.workspace).toEqual(workspace);
    expect(v.workspaceState).toBe("active");
    expect(canResume(v)).toBe(true);
  });

  it("integrar ou descartar encerra o worktree e impede retomar", () => {
    const events = started();
    const integrated = viewFromEvents([...events, ev({ type: "workspace.integrated", branch: workspace.branch, into: "main", commit: "abc1234" })]);
    expect(integrated.workspaceState).toBe("integrated");
    expect(canResume(integrated)).toBe(false);

    const discarded = viewFromEvents([...events, ev({ type: "workspace.discarded", branch: workspace.branch })]);
    expect(discarded.workspaceState).toBe("discarded");
    expect(canResume(discarded)).toBe(false);
  });

  it("run sem isolamento não tem worktree", () => {
    seq = 0;
    const v = viewFromEvents([ev({ type: "run.started", graphId: "g", task: "t", cwd: "/p" }), ev({ type: "run.finished", status: "failed", costUsd: 0 })]);
    expect(v.workspace).toBeUndefined();
    expect(v.workspaceState).toBe("none");
    expect(canResume(v)).toBe(true);
  });

  it("eventos do ciclo de vida do worktree não mudam o status da run", () => {
    const v = applyEvent({ ...emptyView, status: "failed" }, ev({ type: "workspace.discarded", branch: "x" }));
    expect(v.status).toBe("failed");
  });
});

describe("ramos paralelos na visão", () => {
  it("nomeia cada ramo pelo nó em que ele começou", () => {
    seq = 0;
    const events = [
      ev({
        type: "fork.started",
        nodeId: "f",
        groupId: "f#1",
        isolated: true,
        branches: [
          { branchId: "f#1:0", to: "a" },
          { branchId: "f#1:1", to: "b" },
        ],
      }),
    ];
    expect(branchTargets(events)).toEqual({ "f#1:0": "a", "f#1:1": "b" });
    expect(branchTargets([])).toEqual({});
  });

  it("nós de ramos em paralelo aparecem rodando ao mesmo tempo; a falha de um não derruba a run", () => {
    seq = 0;
    let v = applyEvent(emptyView, ev({ type: "run.started", graphId: "g", task: "t", cwd: "/p" }));
    v = applyEvent(v, ev({ type: "node.started", nodeId: "a", visit: 1 }, "f#1:0"));
    v = applyEvent(v, ev({ type: "node.started", nodeId: "b", visit: 1 }, "f#1:1"));
    expect(v.nodeStatus).toEqual({ a: "running", b: "running" });

    v = applyEvent(v, ev({ type: "node.failed", nodeId: "b", visit: 1, error: "x" }, "f#1:1"));
    v = applyEvent(v, ev({ type: "branch.failed", groupId: "f#1", branchId: "f#1:1", reason: "node_error", message: "x" }, "f#1:1"));
    expect(v.status).toBe("running");
    expect(v.nodeStatus).toEqual({ a: "running", b: "failed" });
  });
});

describe("fork e join no editor", () => {
  const graph = parseGraph({
    version: 1,
    id: "p",
    name: "p",
    entry: "f",
    nodes: [
      { id: "f", type: "fork", isolate: false },
      { id: "a", type: "command", command: "echo a" },
      { id: "b", type: "command", command: "echo b" },
      { id: "j", type: "join" },
      { id: "fim", type: "end" },
    ],
    edges: [
      { id: "1", from: "f", to: "a" },
      { id: "2", from: "f", to: "b" },
      { id: "3", from: "a", to: "j" },
      { id: "4", from: "b", to: "j" },
      { id: "5", from: "j", to: "fim", condition: { path: "ok", equals: true } },
    ],
  });

  it("faz ida e volta preservando fork (com isolate) e join", () => {
    const { meta, nodes, edges } = graphToFlow(graph);
    const back = validateGraph(flowToGraphInput(meta, nodes, edges));
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    expect(back.graph.nodes.find((n) => n.id === "f")).toMatchObject({ type: "fork", isolate: false });
    expect(back.graph.nodes.find((n) => n.id === "j")).toMatchObject({ type: "join" });
  });

  it("o layout coloca os ramos na mesma coluna, um embaixo do outro", () => {
    const { nodes } = graphToFlow(graph);
    const pos = (id: string) => nodes.find((n) => n.id === id)!.position;
    expect(pos("a").x).toBe(pos("b").x);
    expect(pos("a").y).not.toBe(pos("b").y);
    expect(pos("j").x).toBeGreaterThan(pos("a").x);
    expect(markBackEdges(nodes, graphToFlow(graph).edges).every((e) => e.data?.back === false)).toBe(true);
  });

  it("saídas de fork mostram 'paralelo' (ou o rótulo), sem prioridade nem 'senão'", () => {
    const { edges } = graphToFlow(graph);
    const forks = new Set(["f"]);
    expect(edgeCaption(edges, edges.find((e) => e.id === "1")!, forks)).toBe("paralelo");
    expect(edgeCaption(edges, { ...edges.find((e) => e.id === "2")!, label: "testes" }, forks)).toBe("testes");
    // sem informar o fork, cairia na regra comum (prioridade + senão): o parâmetro é o que evita isso
    expect(edgeCaption(edges, edges.find((e) => e.id === "1")!)).toContain("#1");
  });

  it("explica por que um fork mal desenhado não pode ser salvo, citando o nó", () => {
    const { meta, nodes, edges } = graphToFlow(graph);
    const withCondition = edges.map((e) => (e.id === "1" ? { ...e, data: { condition: { path: "x", equals: true } } } : e));
    const r1 = validateGraph(flowToGraphInput(meta, nodes, withCondition));
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.issues.join("\n")).toMatch(/Aresta "1".*remova a condição/);

    const r2 = validateGraph(flowToGraphInput(meta, nodes, edges.filter((e) => e.id !== "2")));
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.issues.join("\n")).toMatch(/fork "f" precisa de ao menos 2 saídas/);
  });

  it("os nós novos fork e join têm os campos certos", () => {
    expect(newNodeSpec("fork", "f")).toMatchObject({ type: "fork", isolate: true });
    expect(newNodeSpec("join", "j")).toMatchObject({ type: "join" });
  });
});
