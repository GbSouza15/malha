import { describe, expect, it } from "vitest";
import { anchorOf, numberLines, reviewMessage, type DiffComment } from "./diffComments";

const LINES = ["index 1..2 100644", "--- a/src/a.ts", "+++ b/src/a.ts", "@@ -10,3 +10,4 @@ function x()", " const a = 1;", "-const b = 2;", "+const b = 3;", "+const c = 4;", " return a;", "\\ No newline at end of file"];

describe("revisão no diff", () => {
  it("numera as linhas pelos cabeçalhos @@", () => {
    const n = numberLines(LINES);
    expect(n.slice(0, 3).every((l) => l.kind === "meta" && l.old === undefined && l.new === undefined)).toBe(true);
    expect(n[3]!.kind).toBe("hunk");
    expect(n[4]).toMatchObject({ kind: "ctx", old: 10, new: 10 });
    expect(n[5]).toMatchObject({ kind: "del", old: 11 });
    expect(n[5]!.new).toBeUndefined();
    expect(n[6]).toMatchObject({ kind: "add", new: 11 });
    expect(n[7]).toMatchObject({ kind: "add", new: 12 });
    expect(n[8]).toMatchObject({ kind: "ctx", old: 12, new: 13 });
    expect(n[9]!.kind).toBe("meta");
  });

  it("comentário fica na linha nova; na removida, na antiga", () => {
    const n = numberLines(LINES);
    expect(anchorOf(n[6]!)).toEqual({ line: 11, side: "new" });
    expect(anchorOf(n[5]!)).toEqual({ line: 11, side: "old" });
    expect(anchorOf(n[3]!)).toBeNull();
  });

  it("junta os comentários num pedido, por arquivo e linha", () => {
    const c = (o: Partial<DiffComment>): DiffComment => ({ id: "x", path: "src/a.ts", line: 1, side: "new", code: "+x", text: "t", ...o });
    const msg = reviewMessage([c({ line: 12, text: "use let" }), c({ path: "b.ts", line: 3, side: "old", code: "-old `y`", text: "não apague\nisto" }), c({ line: 2, text: "nome ruim" })]);
    expect(msg).toContain("Revisei o diff");
    expect(msg.indexOf("nome ruim")).toBeLessThan(msg.indexOf("use let"));
    expect(msg).toContain("`src/a.ts`, linha 2:");
    expect(msg).toContain("`b.ts`, linha 3 do arquivo antigo (removida):");
    expect(msg).toContain("`-old 'y'`");
    expect(msg).toContain("não apague\n   isto");
  });
});
