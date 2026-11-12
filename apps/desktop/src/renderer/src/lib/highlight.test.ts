import { describe, expect, it } from "vitest";
import { langOf, mergeTokens } from "./highlight";

describe("cores do código", () => {
  it("reconhece a linguagem pela extensão", () => {
    expect(langOf("src/upload.ts")).toBe("typescript");
    expect(langOf("C:\\app\\Main.JAVA")).toBe("java");
    expect(langOf("Dockerfile")).toBe("docker");
    expect(langOf("notas.xyz")).toBeNull();
  });
  it("junta as cores com o destaque do que mudou, cortando nos mesmos pontos", () => {
    const tokens = [
      { text: "return ", color: "#f00" },
      { text: "res", color: "#0f0" },
      { text: "(400);", color: "#00f" },
    ];
    const pieces = [
      { text: "return ", changed: false },
      { text: "res(4", changed: true },
      { text: "00);", changed: false },
    ];
    expect(mergeTokens(tokens, pieces)).toEqual([
      { text: "return ", color: "#f00", changed: false },
      { text: "res", color: "#0f0", changed: true },
      { text: "(4", color: "#00f", changed: true },
      { text: "00);", color: "#00f", changed: false },
    ]);
  });
});
