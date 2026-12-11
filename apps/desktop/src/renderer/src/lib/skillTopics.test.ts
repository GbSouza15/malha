import { describe, expect, it } from "vitest";
import { popularHits, SKILL_TOPICS } from "./skillTopics";

const hit = (name: string, installs: number) => ({ source: "dono/repo", slug: name, name, installs });

describe("skills populares por tema", () => {
  it("das primeiras respostas da busca, as mais instaladas primeiro", () => {
    const hits = [hit("a", 10), hit("b", 500), hit("c", 50), hit("d", 5), hit("e", 70), hit("f", 1), hit("g", 2), hit("h", 3), hit("longe-do-tema", 9_999_999)];
    expect(popularHits(hits).map((h) => h.name)).toEqual(["b", "e", "c", "a", "d"]);
  });

  it("menos respostas que o tamanho da lista: mostra o que veio", () => {
    expect(popularHits([hit("x", 1), hit("y", 2)]).map((h) => h.name)).toEqual(["y", "x"]);
    expect(popularHits([])).toEqual([]);
  });

  it("cada tema busca em inglês, com pelo menos duas letras", () => {
    for (const topic of SKILL_TOPICS) expect(topic.query).toMatch(/^[a-z ]{2,}$/);
  });
});
