import { parseGraph } from "@malha/graph-schema";
import { describe, expect, it } from "vitest";
import { MEMORY_LIMIT, mapperGraph, projectOfPath, withProjectMemory } from "./projects";

describe("projetos", () => {
  const projects = [
    { id: "a", repo: "C:\\dev\\loja" },
    { id: "b", repo: "C:\\dev\\loja\\admin" },
    { id: "c", repo: "C:\\dev\\site" },
  ];
  it("acha o projeto pela pasta: o mais específico, sem confundir pastas com o mesmo começo", () => {
    expect(projectOfPath(projects, "C:\\dev\\loja\\src\\a.ts")?.id).toBe("a");
    expect(projectOfPath(projects, "C:\\dev\\loja\\admin\\x")?.id).toBe("b");
    expect(projectOfPath(projects, "C:\\dev\\loja-antiga")).toBeUndefined();
    expect(projectOfPath(projects, "C:\\dev\\site")?.id).toBe("c");
  });

  it("entrega a memória a cada agente, cortando o que passa do limite", () => {
    const g = parseGraph({
      version: 1,
      id: "g",
      name: "G",
      entry: "dev",
      nodes: [
        { id: "dev", type: "agent", role: "dev", systemPrompt: "Faça." },
        { id: "t", type: "command", command: "npm test" },
      ],
      edges: [{ id: "e", from: "dev", to: "t" }],
    });
    const out = withProjectMemory(g, { name: "Loja", memory: "## Comandos\nnpm test" });
    const dev = out.nodes.find((n) => n.id === "dev") as { systemPrompt: string };
    expect(dev.systemPrompt).toContain('Faça.\n\n# Sobre o projeto "Loja"');
    expect(dev.systemPrompt).toContain("npm test");
    expect(withProjectMemory(g, { name: "Loja", memory: " " })).toBe(g);
    const long = withProjectMemory(g, { name: "L", memory: "x".repeat(MEMORY_LIMIT + 50) });
    expect((long.nodes[0] as { systemPrompt: string }).systemPrompt).toContain("foi cortada aqui");
  });

  it("o mapeador é um pipeline válido que só lê", () => {
    const g = parseGraph(mapperGraph());
    expect(g.nodes[0]).toMatchObject({ type: "agent", allowedTools: ["Read", "Glob", "Grep"], permissionMode: "dontAsk" });
  });
});
