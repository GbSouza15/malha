import { describe, expect, it } from "vitest";
import type { ConflictFile } from "../../../shared/api";
import { buildContent, conflictBlocks } from "./mergeContent";

const file = (content: string): ConflictFile => ({
  path: "a.ts",
  resolved: false,
  content,
  segments: [
    { kind: "text", lines: ["um"] },
    { kind: "conflict", ours: ["nosso"], base: ["base"], theirs: ["deles"] },
    { kind: "text", lines: ["dois"] },
    { kind: "conflict", ours: ["x"], base: [], theirs: ["y"] },
    { kind: "text", lines: [""] },
  ],
});

describe("montar o arquivo resolvido", () => {
  it("acha os blocos em conflito", () => {
    expect(conflictBlocks(file("um\n"))).toEqual([1, 3]);
  });
  it("só monta quando todos os blocos estão decididos", () => {
    expect(buildContent(file("um\n"), { 1: ["deles"] })).toBeNull();
    expect(buildContent(file("um\n"), undefined)).toBeNull();
    expect(buildContent(file("um\n"), { 1: ["deles"], 3: ["x", "y"] })).toBe("um\ndeles\ndois\nx\ny\n");
  });
  it("um bloco decidido como vazio apaga as linhas", () => {
    expect(buildContent(file("um\n"), { 1: [], 3: ["x"] })).toBe("um\ndois\nx\n");
  });
  it("mantém o CRLF do arquivo nas linhas escolhidas", () => {
    const f = file("um\r\n");
    f.segments = [
      { kind: "text", lines: ["um\r"] },
      { kind: "conflict", ours: ["a\r"], base: [], theirs: ["b\r"] },
      { kind: "text", lines: [""] },
    ];
    expect(buildContent(f, { 0: [], 1: ["novo"] })).toBe("um\r\nnovo\r\n");
  });
});
