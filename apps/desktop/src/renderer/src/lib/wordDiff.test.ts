import { describe, expect, it } from "vitest";
import { wordDiff } from "./wordDiff";

const changed = (p: Array<{ text: string; changed: boolean }>) => p.filter((x) => x.changed).map((x) => x.text);

describe("diferença palavra a palavra", () => {
  it("destaca só o que mudou dentro da linha", () => {
    const d = wordDiff('  if (!file) return res(400);', '  if (!file) return error(400, "sem arquivo");');
    expect(changed(d.before)).toEqual(["res"]);
    expect(changed(d.after)).toEqual(["error", ', "sem arquivo"']);
    expect(d.after.map((p) => p.text).join("")).toBe('  if (!file) return error(400, "sem arquivo");');
  });
  it("linha igual não tem destaque; linha enorme conta inteira", () => {
    expect(changed(wordDiff("a b", "a b").after)).toEqual([]);
    const big = "x ".repeat(500);
    expect(wordDiff(big, big + "y").after).toEqual([{ text: big + "y", changed: true }]);
  });
});
