import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import { TEMPLATES } from "@malha/templates";
import {
  autoLayout,
  conditionValueType,
  edgeCaption,
  edgePriority,
  flowToGraphInput,
  graphToFlow,
  markBackEdges,
  moveEdgePriority,
  newNodeSpec,
  parseConditionValue,
  uniqueId,
  validateGraph,
} from "./flow";

const example = parseGraph(JSON.parse(readFileSync(new URL("../../../../../../examples/dev-review.json", import.meta.url), "utf8")));

describe("graphToFlow / flowToGraphInput", () => {
  it("faz ida e volta sem perder nada do grafo de exemplo", () => {
    const { meta, nodes, edges } = graphToFlow(example);
    const back = validateGraph(flowToGraphInput(meta, nodes, edges));
    expect(back.ok).toBe(true);
    if (!back.ok) return;

    // Posições foram geradas pelo layout; fora isso o grafo é idêntico.
    const strip = (g: typeof example) => ({ ...g, nodes: g.nodes.map(({ position, ...n }) => n) });
    expect(strip(back.graph)).toEqual(strip(example));
    expect(back.graph.nodes.every((n) => n.position)).toBe(true);
  });

  it("mantém a descrição do pipeline ao editar e salvar", () => {
    expect(example.description).toBeTruthy();
    const { meta, nodes, edges } = graphToFlow(example);
    const back = validateGraph(flowToGraphInput(meta, nodes, edges));
    expect(back.ok && back.graph.description).toBe(example.description);
  });

  it("todo modelo da galeria passa pelo editor e volta idêntico (fora as posições)", () => {
    const strip = (g: typeof example) => ({ ...g, nodes: g.nodes.map(({ position, ...n }) => n) });
    for (const t of TEMPLATES) {
      const { meta, nodes, edges } = graphToFlow(t.graph);
      const back = validateGraph(flowToGraphInput(meta, nodes, edges));
      expect(back.ok, t.id).toBe(true);
      if (back.ok) expect(strip(back.graph), t.id).toEqual(strip(t.graph));
    }
  });

  it("preserva a ordem das arestas (prioridade) e as condições", () => {
    const { meta, nodes, edges } = graphToFlow(example);
    expect(edges.map((e) => e.id)).toEqual(example.edges.map((e) => e.id));
    const g = validateGraph(flowToGraphInput(meta, nodes, edges));
    expect(g.ok && g.graph.edges.find((e) => e.id === "test-dev")?.condition).toEqual({ path: "ok", equals: false });
  });

  it("mantém posições existentes quando todos os nós têm posição", () => {
    const withPos = parseGraph({
      ...example,
      nodes: example.nodes.map((n, i) => ({ ...n, position: { x: i * 10, y: 5 } })),
    });
    const { nodes } = graphToFlow(withPos);
    expect(nodes.map((n) => n.position)).toEqual(withPos.nodes.map((n) => n.position));
  });
});

describe("autoLayout", () => {
  it("coloca a entrada na coluna 0 e avança uma coluna por salto", () => {
    const pos = autoLayout(["a", "b", "c", "d"], [{ from: "a", to: "b" }, { from: "b", to: "c" }, { from: "c", to: "a" }], "a");
    expect(pos.get("a")!.x).toBe(0);
    expect(pos.get("b")!.x).toBeLessThan(pos.get("c")!.x);
  });

  it("não sobrepõe nós da mesma coluna e acomoda nós inalcançáveis", () => {
    const pos = autoLayout(["a", "b", "c", "orfao"], [{ from: "a", to: "b" }, { from: "a", to: "c" }], "a");
    expect(pos.get("b")!.x).toBe(pos.get("c")!.x);
    expect(pos.get("b")!.y).not.toBe(pos.get("c")!.y);
    expect(pos.has("orfao")).toBe(true);
    const keys = [...pos.values()].map((p) => `${p.x},${p.y}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("validateGraph", () => {
  it("cita o nó pelo id nas mensagens", () => {
    const { meta, nodes, edges } = graphToFlow(example);
    const broken = nodes.map((n) =>
      n.id === "test" ? { ...n, data: { spec: { ...n.data.spec, command: "" } as typeof n.data.spec } } : n,
    );
    const res = validateGraph(flowToGraphInput(meta, broken, edges));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.issues.join("\n")).toMatch(/Nó "test" \(command\)/);
  });

  it("aponta entrada inexistente", () => {
    const { meta, nodes, edges } = graphToFlow(example);
    const res = validateGraph(flowToGraphInput({ ...meta, entry: "fantasma" }, nodes, edges));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.issues.join("\n")).toMatch(/entrada/);
  });
});

describe("prioridade de arestas", () => {
  const { edges } = graphToFlow(example);

  it("informa a posição entre as saídas do mesmo nó", () => {
    expect(edgePriority(edges, "test-dev")).toEqual({ index: 1, total: 2 });
    expect(edgePriority(edges, "test-rev")).toEqual({ index: 2, total: 2 });
    expect(edgePriority(edges, "dev-test")).toEqual({ index: 1, total: 1 });
  });

  it("troca com a irmã sem mexer nas arestas de outros nós", () => {
    const moved = moveEdgePriority(edges, "test-dev", 1);
    expect(edgePriority(moved, "test-dev")).toEqual({ index: 2, total: 2 });
    expect(moved.filter((e) => e.source !== "test").map((e) => e.id)).toEqual(
      edges.filter((e) => e.source !== "test").map((e) => e.id),
    );
    expect(moveEdgePriority(edges, "test-dev", -1)).toBe(edges); // já é a primeira
  });

  it("monta a legenda com prioridade, rótulo e condição", () => {
    const e = edges.find((x) => x.id === "test-dev")!;
    expect(edgeCaption(edges, e)).toBe("#1 · falhou · ok = false");
    const single = edges.find((x) => x.id === "dev-test")!;
    expect(edgeCaption(edges, single)).toBe("");
  });
});

describe("markBackEdges", () => {
  it("marca só as arestas de loop e dá uma pista diferente a cada uma", () => {
    const { nodes, edges } = graphToFlow(example);
    const marked = markBackEdges(nodes, edges);
    const byId = Object.fromEntries(marked.map((e) => [e.id, e.data]));

    expect(byId["test-dev"]?.back).toBe(true);
    expect(byId["rev-dev"]?.back).toBe(true);
    expect(byId["dev-test"]?.back).toBe(false);
    expect(byId["rev-gate"]?.back).toBe(false);
    expect(byId["test-dev"]?.lane).not.toBe(byId["rev-dev"]?.lane);
    expect(byId["dev-test"]?.lane).toBeUndefined();
  });

  it("os campos derivados não vão para o arquivo salvo", () => {
    const { meta, nodes, edges } = graphToFlow(example);
    const res = validateGraph(flowToGraphInput(meta, nodes, markBackEdges(nodes, edges)));
    expect(res.ok && JSON.stringify(res.graph)).not.toMatch(/"back"|"lane"/);
  });
});

describe("fábricas e valores", () => {
  it("gera ids únicos", () => {
    expect(uniqueId("agent", ["agent", "agent-2"])).toBe("agent-3");
    expect(uniqueId("novo", ["agent"])).toBe("novo");
  });

  it("os nós novos passam no schema (exceto o que o usuário precisa preencher)", () => {
    for (const type of ["agent", "command", "router", "gate", "end"] as const) {
      const spec = newNodeSpec(type, "n");
      const res = validateGraph({
        version: 1,
        id: "g",
        name: "g",
        entry: "n",
        nodes: [spec],
        edges: [],
        limits: { maxVisitsPerNode: 5 },
      });
      expect(res.ok, type).toBe(true);
    }
  });

  it("converte o valor digitado da condição", () => {
    expect(parseConditionValue("boolean", "true")).toBe(true);
    expect(parseConditionValue("boolean", "false")).toBe(false);
    expect(parseConditionValue("number", "3")).toBe(3);
    expect(parseConditionValue("number", "abc")).toBe(0);
    expect(parseConditionValue("null", "")).toBeNull();
    expect(parseConditionValue("string", "ok")).toBe("ok");
    expect(conditionValueType(null)).toBe("null");
    expect(conditionValueType(false)).toBe("boolean");
  });
});
