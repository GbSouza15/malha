import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pipelineName, RecentPipelines } from "./recent";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "malha-recent-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const pipeline = (name: string) => {
  const path = join(dir, `${name}.json`);
  writeFileSync(path, "{}");
  return path;
};

describe("RecentPipelines", () => {
  it("lista o mais novo primeiro e não reordena ao salvar de novo", () => {
    const r = new RecentPipelines(join(dir, "recent.json"));
    const a = pipeline("a");
    const b = pipeline("b");
    r.add(a, "A");
    r.add(b, "B");
    r.add(a, "A renomeado");
    expect(r.list().map((e) => e.name)).toEqual(["B", "A renomeado"]);
  });

  it("esconde arquivos que não existem mais e tira da lista sem apagar o arquivo", () => {
    const r = new RecentPipelines(join(dir, "recent.json"));
    const a = pipeline("a");
    const b = pipeline("b");
    r.add(a, "A");
    r.add(b, "B");
    rmSync(b);
    expect(r.list().map((e) => e.name)).toEqual(["A"]);
    r.remove(a);
    expect(r.list()).toEqual([]);
    expect(r.has(a)).toBe(false);
  });

  it("só conhece caminhos que entraram na lista", () => {
    const r = new RecentPipelines(join(dir, "recent.json"));
    const a = pipeline("a");
    expect(r.has(a)).toBe(false);
    r.add(a, "A");
    expect(r.has(a)).toBe(true);
  });

  it("começa vazia com arquivo de lista corrompido", () => {
    writeFileSync(join(dir, "recent.json"), "não é json");
    expect(new RecentPipelines(join(dir, "recent.json")).list()).toEqual([]);
  });
});

describe("pipelineName", () => {
  it("usa o nome do JSON e cai no nome do arquivo", () => {
    expect(pipelineName('{"name":"  Revisão  "}', "x.json")).toBe("Revisão");
    expect(pipelineName("lixo", "meu-pipeline.json")).toBe("meu-pipeline");
    expect(pipelineName('{"name":""}', "vazio.JSON")).toBe("vazio");
  });
});
