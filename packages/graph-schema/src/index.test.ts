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

  it("explica em português o que está errado em campo obrigatório vazio", () => {
    const bad = {
      ...base,
      nodes: [{ id: "dev", type: "command", command: "" }, base.nodes[1]],
    };
    expect(() => parseGraph(bad)).toThrow(/não pode ficar vazio/);
  });

  describe("fork e join", () => {
    const parallel = (edges: unknown[]) => ({
      ...base,
      entry: "f",
      nodes: [
        { id: "f", type: "fork" },
        { id: "a", type: "command", command: "echo a" },
        { id: "b", type: "command", command: "echo b" },
        { id: "j", type: "join" },
      ],
      edges,
    });
    const good = [
      { id: "1", from: "f", to: "a" },
      { id: "2", from: "f", to: "b" },
      { id: "3", from: "a", to: "j" },
      { id: "4", from: "b", to: "j" },
    ];

    it("aceita um fork com duas saídas e aplica isolate=true por padrão", () => {
      const g = parseGraph(parallel(good));
      expect(g.nodes[0]).toMatchObject({ type: "fork", isolate: true });
    });

    it("rejeita fork com menos de 2 saídas", () => {
      expect(() => parseGraph(parallel(good.slice(1)))).toThrow(/precisa de ao menos 2 saídas/);
    });

    it("rejeita condição numa saída de fork (todas são seguidas)", () => {
      const bad = [{ ...good[0], condition: { path: "x", equals: true } }, ...good.slice(1)];
      expect(() => parseGraph(parallel(bad))).toThrow(/remova a condição/);
    });

    it("rejeita duas saídas do fork para o mesmo nó", () => {
      const bad = [good[0], { id: "dup", from: "f", to: "a" }, ...good.slice(2)];
      expect(() => parseGraph(parallel(bad))).toThrow(/tem duas saídas para/);
    });
  });

  it("rejeita ids de nó duplicados", () => {
    const bad = { ...base, nodes: [base.nodes[0], base.nodes[0]] };
    expect(() => parseGraph(bad)).toThrow(/duplicado/);
  });

  it("rejeita ids que mexeriam no protótipo dos objetos do engine; aceita outros caracteres", () => {
    for (const id of ["__proto__", "constructor", "prototype"]) {
      const bad = { ...base, entry: id, nodes: [{ ...base.nodes[0], id }, base.nodes[1]], edges: [] };
      expect(() => parseGraph(bad)).toThrow(/id reservado/);
    }
    const ok = { ...base, entry: "dev ç/1", nodes: [{ ...base.nodes[0], id: "dev ç/1" }, base.nodes[1]], edges: [] };
    expect(parseGraph(ok).entry).toBe("dev ç/1");
  });
});

describe("description", () => {
  const base = { version: 1, id: "x", name: "X", entry: "a", nodes: [{ id: "a", type: "end" }] };
  it("é opcional e preservada", () => {
    expect(parseGraph(base).description).toBeUndefined();
    expect(parseGraph({ ...base, description: "para quê serve" }).description).toBe("para quê serve");
  });
});
