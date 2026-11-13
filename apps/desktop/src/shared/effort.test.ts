import { describe, expect, it } from "vitest";
import { effortOptions, isEffort } from "./effort";

describe("esforço", () => {
  it("sem saber o que o modelo aceita, oferece todos os níveis, do mais leve ao mais pesado", () => {
    expect(effortOptions(undefined)).toEqual(["low", "medium", "high", "xhigh", "max"]);
  });

  it("com a lista do modelo, só os níveis dele, na ordem certa", () => {
    expect(effortOptions(["high", "low"])).toEqual(["low", "high"]);
  });

  it("o nível já escolhido não some quando o modelo novo não aceita", () => {
    expect(effortOptions(["low", "medium"], "max")).toEqual(["low", "medium", "max"]);
    expect(effortOptions([], undefined)).toEqual([]);
  });

  it("só aceita os nomes conhecidos", () => {
    expect(isEffort("xhigh")).toBe(true);
    expect(isEffort("minimal")).toBe(false);
    expect(isEffort(undefined)).toBe(false);
  });
});
