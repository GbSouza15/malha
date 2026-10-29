import { describe, expect, it } from "vitest";
import { parseGraph } from "./index.js";

const base = {
  version: 1,
  id: "dev-review",
  name: "Dev e revisão",
  entry: "dev",
  nodes: [
    { id: "dev", type: "agent", role: "dev", systemPrompt: "Implemente." },
    { id: "rev", type: "agent", role: "revisor", systemPrompt: "Revise." },
  ],
  edges: [
    { id: "e1", from: "dev", to: "rev" },
    {
      id: "e2",
      from: "rev",
      to: "dev",
      condition: { path: "approved", equals: false },
    },
  ],
};

describe("parseGraph", () => {
  it("aceita um grafo dev ⇄ revisor e aplica defaults", () => {
    const g = parseGraph(base);
    expect(g.limits.maxVisitsPerNode).toBe(5);
    expect(g.nodes[0]).toMatchObject({ permissionMode: "acceptEdits" });
  });

  it("rejeita aresta para nó inexistente", () => {
    const bad = { ...base, edges: [{ id: "e1", from: "dev", to: "fantasma" }] };
    expect(() => parseGraph(bad)).toThrow(/inexistente/);
  });

  it("rejeita nó de entrada inexistente", () => {
    expect(() => parseGraph({ ...base, entry: "x" })).toThrow(/entrada/);
  });

  it("rejeita ids de nó duplicados", () => {
    const bad = { ...base, nodes: [base.nodes[0], base.nodes[0]] };
    expect(() => parseGraph(bad)).toThrow(/duplicado/);
  });
});
