import { describe, expect, it } from "vitest";
import { lruGet } from "./lru";

describe("lruGet", () => {
  it("guarda só os usados por último e reaproveita o que está no cache", () => {
    const cache = new Map<string, number>();
    let made = 0;
    const get = (k: string) => lruGet(cache, k, 2, () => ++made);
    expect(get("a")).toBe(1);
    expect(get("b")).toBe(2);
    expect(get("a")).toBe(1); // "a" vira o mais recente
    expect(get("c")).toBe(3); // sai "b", o usado há mais tempo
    expect([...cache.keys()]).toEqual(["a", "c"]);
    expect(get("b")).toBe(4);
    expect(made).toBe(4);
  });
});
