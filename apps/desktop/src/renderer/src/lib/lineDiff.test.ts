import { describe, expect, it } from "vitest";
import { diffLines, hunksOf, oldLinesOf, replaceRange, splitText } from "./lineDiff";

const apply = (a: string[], b: string[]) => {
  const ops = diffLines(a, b);
  return { old: ops.filter((o) => o.kind !== "+").map((o) => o.text), now: ops.filter((o) => o.kind !== "-").map((o) => o.text), ops };
};

describe("diffLines", () => {
  it("reconstrói os dois lados e acha a menor mudança", () => {
    const a = ["a", "b", "c", "d", "e"];
    const b = ["a", "x", "c", "d", "e", "f"];
    const r = apply(a, b);
    expect(r.old).toEqual(a);
    expect(r.now).toEqual(b);
    expect(r.ops.filter((o) => o.kind !== " ").map((o) => o.kind + o.text)).toEqual(["-b", "+x", "+f"]);
  });
  it("aleatório: sempre reconstrói", () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 5).toString();
    for (let t = 0; t < 200; t++) {
      const a = Array.from({ length: (t * 7) % 23 }, rnd);
      const b = Array.from({ length: (t * 5) % 19 }, rnd);
      const r = apply(a, b);
      expect(r.old).toEqual(a);
      expect(r.now).toEqual(b);
    }
  });
  it("vazios", () => {
    expect(apply([], ["a"]).ops).toEqual([{ kind: "+", newNo: 1, text: "a" }]);
    expect(apply(["a"], []).ops).toEqual([{ kind: "-", oldNo: 1, text: "a" }]);
  });
});

describe("hunksOf e desfazer um trecho", () => {
  it("trechos com contexto; desfazer volta ao antigo só naquele trecho", () => {
    const a = Array.from({ length: 30 }, (_, i) => `l${i}`);
    const b = [...a];
    b[2] = "MUDOU";
    b.splice(20, 0, "NOVA");
    const hunks = hunksOf(diffLines(a, b));
    expect(hunks).toHaveLength(2);
    expect(hunks[0]).toMatchObject({ oldStart: 0, newStart: 0, oldCount: 6, newCount: 6 });
    const h = hunks[1]!;
    const back = replaceRange(b, h.newStart, h.newCount, oldLinesOf(h));
    expect(back[2]).toBe("MUDOU");
    expect(back.includes("NOVA")).toBe(false);
    expect(back).toHaveLength(30);
  });
  it("a chave do trecho depende só do que mudou", () => {
    const k1 = hunksOf(diffLines(["a", "b"], ["a", "c"]))[0]!.key;
    const k2 = hunksOf(diffLines(["z", "a", "b"], ["z", "a", "c"]))[0]!.key;
    expect(k1).toBe(k2);
  });
});

it("splitText guarda o fim de linha", () => {
  expect(splitText("a\r\nb\r\n")).toEqual({ lines: ["a", "b", ""], eol: "\r\n" });
  expect(splitText("a\nb")).toEqual({ lines: ["a", "b"], eol: "\n" });
});
