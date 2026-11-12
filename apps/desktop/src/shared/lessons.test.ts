import { describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import { cleanLessonInput, lessonKey, lessonsBlock, withLessons, type Lesson } from "./lessons";

const lesson = (text: string, at: string, extra: Partial<Lesson> = {}): Lesson => ({ id: at, key: "k", agent: "Dev", text, enabled: true, source: "manual", createdAt: at, ...extra });

describe("lições por agente", () => {
  it("a chave é o agente salvo; sem ele, a etapa do pipeline", () => {
    expect(lessonKey("pipe", { id: "dev", agentId: "a1" })).toBe("a1");
    expect(lessonKey("pipe", { id: "dev", fromAgent: "a2" })).toBe("a2");
    expect(lessonKey("pipe", { id: "dev" })).toBe("etapa:pipe/dev");
  });

  it("só as ligadas entram, as mais novas primeiro, uma por linha", () => {
    const block = lessonsBlock([lesson("antiga", "2026-01-01"), lesson("desligada", "2026-03-01", { enabled: false }), lesson("nova\ncom quebra", "2026-02-01")]);
    expect(block).toContain("# Lições das revisões anteriores");
    expect(block.indexOf("- nova com quebra")).toBeLessThan(block.indexOf("- antiga"));
    expect(block).not.toContain("desligada");
    expect(lessonsBlock([lesson("x", "1", { enabled: false })])).toBe("");
  });

  it("cada agente recebe as dele; o resto do pipeline fica igual", () => {
    const graph = parseGraph({
      version: 1,
      id: "pipe",
      name: "Pipe",
      entry: "dev",
      nodes: [
        { id: "dev", type: "agent", role: "Dev", systemPrompt: "Programe.", fromAgent: "a1" },
        { id: "rev", type: "agent", role: "Revisor", systemPrompt: "Revise." },
        { id: "t", type: "command", command: "echo ok" },
      ],
      edges: [{ id: "e", from: "dev", to: "rev" }],
    });
    const out = withLessons(graph, (key) => (key === "a1" ? [lesson("use inglês", "1")] : key === "etapa:pipe/rev" ? [lesson("seja breve", "1")] : []));
    const prompt = (id: string) => (out.nodes.find((n) => n.id === id) as { systemPrompt: string }).systemPrompt;
    expect(prompt("dev")).toMatch(/^Programe\.[\s\S]*- use inglês$/);
    expect(prompt("rev")).toMatch(/- seja breve$/);
    expect(withLessons(graph, () => [])).toBe(graph);
  });

  it("confere o que chega", () => {
    expect(() => cleanLessonInput({ key: "a1", text: "  " })).toThrow();
    expect(() => cleanLessonInput({ key: "", text: "x" })).toThrow();
    expect(() => cleanLessonInput({ key: "a1", text: "x".repeat(601) })).toThrow();
    expect(cleanLessonInput({ key: "a1", text: " use inglês ", source: "hack" })).toEqual({ key: "a1", agent: "a1", text: "use inglês", enabled: true, source: "manual" });
  });
});
