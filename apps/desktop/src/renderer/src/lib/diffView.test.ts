import { describe, expect, it } from "vitest";
import { numberLines } from "./diffComments";
import { diffRows } from "./diffView";

const kinds = (rows: ReturnType<typeof diffRows>) => rows.map((r) => (r.kind === "line" ? r.line.kind : r.kind === "gap" ? `gap${r.count}` : `fold${r.rows.length}`));

describe("diffRows", () => {
  it("tira as linhas técnicas e conta o que fica entre os trechos", () => {
    const lines = numberLines(["index 1..2 100644", "--- a/x.ts", "+++ b/x.ts", "@@ -10,3 +10,3 @@ fn", " a", "-b", "+c", "@@ -40,2 +40,2 @@", "-d", "+e"]);
    expect(kinds(diffRows(lines))).toEqual(["gap9", "ctx", "del", "add", "gap27", "del", "add"]);
  });

  it("recolhe um trecho longo sem mudança, deixando 3 linhas perto de cada mudança", () => {
    const ctx = Array.from({ length: 12 }, (_, i) => ` l${i}`);
    const lines = numberLines(["@@ -1,14 +1,14 @@", "-x", "+y", ...ctx, "-z", "+w"]);
    expect(kinds(diffRows(lines))).toEqual(["del", "add", "ctx", "ctx", "ctx", "fold6", "ctx", "ctx", "ctx", "del", "add"]);
  });

  it("no começo e no fim do arquivo, só o lado com mudança fica à vista", () => {
    const head = Array.from({ length: 8 }, (_, i) => ` h${i}`);
    const lines = numberLines(["@@ -1,10 +1,10 @@", ...head, "-x", "+y"]);
    expect(kinds(diffRows(lines))).toEqual(["fold5", "ctx", "ctx", "ctx", "del", "add"]);
  });

  it("sem trecho nenhum, mostra o que o git disse", () => {
    const lines = numberLines(["old mode 100644", "new mode 100755"]);
    expect(kinds(diffRows(lines))).toEqual(["meta", "meta"]);
  });
});
