import { describe, expect, it } from "vitest";
import type { ReviewComment } from "../shared/review";
import { diffLines, prTargets, reviewTargetOf, safeRef, splitForGitHub } from "./reviews";

describe("PRs vindos do gh", () => {
  it("converte e resume o CI (falha vence, depois rodando, senão passou)", () => {
    const [a, b, c, d] = prTargets([
      { number: 42, title: "Cupom", headRefName: "g/cupom", baseRefName: "main", author: { login: "gabriel" }, url: "https://github.com/x/y/pull/42", changedFiles: 6, statusCheckRollup: [{ conclusion: "SUCCESS", status: "COMPLETED" }, { conclusion: "FAILURE", status: "COMPLETED" }] },
      { number: 41, title: "", headRefName: "a", baseRefName: "", statusCheckRollup: [{ status: "IN_PROGRESS" }] },
      { number: 40, title: "ok", headRefName: "b", baseRefName: "main", statusCheckRollup: [{ conclusion: "SUCCESS", status: "COMPLETED" }, { state: "SUCCESS" }] },
      { number: 39, title: "sem ci", headRefName: "c", baseRefName: "main" },
    ]);
    expect(a).toMatchObject({ kind: "pr", number: 42, author: "gabriel", files: 6, ci: "fail" });
    expect(b).toMatchObject({ title: "PR #41", base: "main", ci: "pending" });
    expect(c!.ci).toBe("pass");
    expect(d!.ci).toBeNull();
  });
  it("ignora itens sem número", () => {
    expect(prTargets([null, "x", { title: "sem número" }])).toEqual([]);
  });
});

describe("safeRef", () => {
  it("aceita nomes comuns e recusa opções, ranges e caracteres especiais", () => {
    expect(safeRef("feature/cupom-2")).toBe("feature/cupom-2");
    for (const bad of ["", "-x", "--upload-pack=evil", "a..b", "a b", "a~1", "a^", "a:b", "x.lock", "x/", "a\\b"]) expect(() => safeRef(bad)).toThrow(/inválido/);
  });
});

describe("linhas do diff e publicação no GitHub", () => {
  const patch = ["diff --git a/src/a.ts b/src/a.ts", "--- a/src/a.ts", "+++ b/src/a.ts", "@@ -1,3 +1,4 @@", " um", "-dois", "+dois!", "+três", " quatro", ""].join("\n");
  it("guarda só as linhas do arquivo novo que aparecem no diff", () => {
    expect([...(diffLines(patch).get("src/a.ts") ?? [])].sort()).toEqual([1, 2, 3, 4]);
  });
  it("separa os comentários em linha e fora do diff", () => {
    const c = (path: string, line: number): ReviewComment => ({ id: `${path}${line}`, path, line, severity: "media", text: "x", state: "accepted" });
    const r = splitForGitHub([c("src/a.ts", 3), c("src/a.ts", 9), c("src/b.ts", 1)], diffLines(patch));
    expect(r.inline.map((x) => x.line)).toEqual([3]);
    expect(r.outside.map((x) => `${x.path}:${x.line}`)).toEqual(["src/a.ts:9", "src/b.ts:1"]);
  });
});

describe("revisão guardada na conversa", () => {
  it("lê o alvo e ignora o que não tiver o formato", () => {
    const target = { kind: "pr", number: 7, title: "t", head: "h", base: "main" };
    expect(reviewTargetOf({ review: { target, headCommit: "abc", states: {} } })).toMatchObject({ number: 7 });
    expect(reviewTargetOf({ review: null })).toBeNull();
    expect(reviewTargetOf({ review: { target: "x" } })).toBeNull();
  });
});
