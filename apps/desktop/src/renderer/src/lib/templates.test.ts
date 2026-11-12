import { describe, expect, it } from "vitest";
import { TEMPLATES } from "@malha/templates";
import { mergeTemplates } from "./templates";

const remote = (id: string, graph: unknown = TEMPLATES[0]!.graph, category = "basico") => ({ id, title: id, summary: "um modelo do servidor", category, usesAi: true, graph });

describe("mergeTemplates", () => {
  it("sem modelos do servidor, só os embutidos", () => {
    expect(mergeTemplates(TEMPLATES, []).map((t) => t.id)).toEqual(TEMPLATES.map((t) => t.id));
  });

  it("acrescenta os novos do servidor depois dos embutidos e não repete ids", () => {
    const out = mergeTemplates(TEMPLATES, [remote("novo"), remote(TEMPLATES[0]!.id), remote("novo")]);
    expect(out.map((t) => t.id)).toEqual([...TEMPLATES.map((t) => t.id), "novo"]);
  });

  it("ignora o modelo que este app não entende, sem perder os outros", () => {
    const futuro = { version: 1, id: "f", name: "F", entry: "a", nodes: [{ id: "a", type: "hologram" }], edges: [] };
    const out = mergeTemplates(TEMPLATES, [remote("futuro", futuro), remote("bom")]);
    expect(out.map((t) => t.id)).toContain("bom");
    expect(out.map((t) => t.id)).not.toContain("futuro");
  });

  it("categoria desconhecida cai em básico", () => {
    expect(mergeTemplates([], [remote("x", TEMPLATES[0]!.graph, "categoria-do-futuro")])[0]?.category).toBe("basico");
  });
});
