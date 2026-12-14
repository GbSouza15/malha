import { describe, expect, it } from "vitest";
import { checkWork } from "./api";

describe("checkWork", () => {
  it("guarda só o que foge do padrão", () => {
    expect(checkWork({ mode: "distribute", permission: "ask", sonar: false, zap: false, when: {} })).toEqual({});
    expect(checkWork({ mode: "solo", permission: "auto", sonar: true, zap: true })).toEqual({ mode: "solo", permission: "auto", sonar: true, zap: true });
  });

  it("“quando chamar”: limpa espaços, corta e tira os vazios", () => {
    expect(checkWork({ when: { "agent:a1": "  no fim\n de cada   mudança ", rev: "  ", dev: "x".repeat(400) } })).toEqual({
      when: { "agent:a1": "no fim de cada mudança", dev: "x".repeat(300) },
    });
  });

  it("recusa o que não conhece", () => {
    expect(() => checkWork(null)).toThrow();
    expect(() => checkWork({ mode: "tudo" })).toThrow();
    expect(() => checkWork({ permission: "bypass" })).toThrow();
    expect(() => checkWork({ sonar: "sim" })).toThrow();
    expect(() => checkWork({ when: { "../x": "a" } })).toThrow();
    expect(() => checkWork({ when: { dev: 3 } })).toThrow();
  });
});
