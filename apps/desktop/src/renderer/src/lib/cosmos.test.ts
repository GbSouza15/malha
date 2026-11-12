import { describe, expect, it } from "vitest";
import { COSMOS, COSMOS_KEYS, COSMOS_KINDS, cosmosOf } from "./cosmos";

describe("avatares do universo", () => {
  it("cada objeto tem nome, uma linha sobre ele, uma cor válida e um grupo conhecido", () => {
    expect(COSMOS_KEYS.length).toBeGreaterThanOrEqual(20);
    for (const k of COSMOS_KEYS) {
      const c = COSMOS[k];
      expect(c.name.length, k).toBeGreaterThan(1);
      expect(c.about.length, k).toBeGreaterThan(3);
      expect(c.color, k).toMatch(/^#[0-9a-f]{6}$/i);
      expect(COSMOS_KINDS, k).toContain(c.kind);
    }
  });
  it("os bichinhos de antes viram sempre o mesmo objeto, e ícones desconhecidos também", () => {
    for (const k of COSMOS_KEYS) expect(cosmosOf(k)).toBe(k);
    expect(cosmosOf("antena")).toBe("terra");
    expect(cosmosOf("gato")).toBe("netuno");
    expect(COSMOS_KEYS).toContain(cosmosOf("code"));
    expect(cosmosOf("code")).toBe(cosmosOf("code"));
    expect(COSMOS_KEYS).toContain(cosmosOf(""));
  });
});
