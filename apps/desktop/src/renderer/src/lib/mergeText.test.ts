import { describe, expect, it } from "vitest";
import { buildMerged } from "./mergeText";

describe("arquivo final do merge", () => {
  const segments = [
    { kind: "text" as const, lines: ["um"] },
    { kind: "conflict" as const, ours: ["DOIS (main)"], base: ["dois"], theirs: ["DOIS (feature)"] },
    { kind: "text" as const, lines: ["tres", ""] },
  ];
  it("monta com a escolha de cada bloco e mantém a quebra de linha do fim", () => {
    expect(buildMerged(segments, { 1: { kind: "theirs" } })).toBe("um\nDOIS (feature)\ntres\n");
    expect(buildMerged(segments, { 1: { kind: "both" } })).toBe("um\nDOIS (main)\nDOIS (feature)\ntres\n");
    expect(buildMerged(segments, { 1: { kind: "custom", text: "DOIS" } })).toBe("um\nDOIS\ntres\n");
  });
  it("sem escolha num bloco, ainda não dá para montar", () => {
    expect(buildMerged(segments, {})).toBeNull();
  });
});
