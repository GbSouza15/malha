import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentTrailers, hunkPatch, parseBlame, parsePatch, rejectHunk, reviewRange } from "./review.js";

let repo: string;
const git = (...args: string[]) => execFileSync("git", ["-c", "core.autocrlf=false", ...args], { cwd: repo, encoding: "utf8" }).trim();
/** Commit com um autor escolhido (outra pessoa do time, ou você). */
const commitAs = (name: string, email: string, message: string) => {
  git("add", "-A");
  execFileSync("git", ["-c", `user.name=${name}`, "-c", `user.email=${email}`, "-c", "commit.gpgsign=false", "commit", "-q", "--no-verify", "-m", message], { cwd: repo });
};

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "malha-review-"));
  execFileSync("git", ["init", "-q", repo]);
  git("config", "core.autocrlf", "false");
  git("config", "user.name", "Eu");
  git("config", "user.email", "eu@exemplo.com");
  writeFileSync(join(repo, "app.ts"), ["um", "dois", "tres", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez", ""].join("\n"));
  writeFileSync(join(repo, "velho.ts"), "a\nb\nc\n");
  commitAs("Eu", "eu@exemplo.com", "inicial");
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe("revisão", () => {
  it("diz quem escreveu e quem tirou cada linha: agente (pelos trailers), outra pessoa ou você", async () => {
    const base = git("rev-parse", "HEAD");
    // Outra pessoa muda a linha 2
    writeFileSync(join(repo, "app.ts"), ["um", "DOIS", "tres", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez", ""].join("\n"));
    commitAs("Ana", "ana@time.com", "ana: maiúsculas");
    // Um agente tira a linha 9 e cria um arquivo (commit com a sua identidade, mas assinado)
    writeFileSync(join(repo, "app.ts"), ["um", "DOIS", "tres", "quatro", "cinco", "seis", "sete", "oito", "dez", ""].join("\n"));
    writeFileSync(join(repo, "novo.ts"), "export const x = 1;\n");
    commitAs("Eu", "eu@exemplo.com", `malha: dev\n\n${agentTrailers("Dev", "dev", "run-123")}`);
    // Você renomeia um arquivo
    git("mv", "velho.ts", "renomeado.ts");
    commitAs("Eu", "eu@exemplo.com", "renomeia");

    const r = await reviewRange(repo, base, "HEAD");
    const byPath = Object.fromEntries(r.files.map((f) => [f.path, f]));
    const who = (sha?: string) => (sha ? r.commits[sha]!.author : undefined);

    const app = byPath["app.ts"]!;
    expect(app.status).toBe("modified");
    expect(app.additions).toBe(1);
    expect(app.deletions).toBe(2);
    const added = app.hunks.flatMap((h) => h.lines).find((l) => l.kind === "add")!;
    expect(added.text).toBe("DOIS");
    expect(who(added.commit)).toEqual({ kind: "person", name: "Ana", email: "ana@time.com", you: false });
    const removed = app.hunks.flatMap((h) => h.lines).filter((l) => l.kind === "del");
    expect(removed.map((l) => [l.text, who(l.commit)?.kind === "person" ? (who(l.commit) as { name: string }).name : (who(l.commit) as { name: string }).name])).toEqual([
      ["dois", "Ana"],
      ["nove", "Dev"],
    ]);
    expect(who(removed[1]!.commit)).toEqual({ kind: "agent", name: "Dev", step: "dev", runId: "run-123" });

    expect(byPath["novo.ts"]).toMatchObject({ status: "added", additions: 1 });
    expect(who(byPath["novo.ts"]!.commits[0])).toMatchObject({ kind: "agent", name: "Dev" });
    expect(byPath["renomeado.ts"]).toMatchObject({ status: "renamed", oldPath: "velho.ts", hunks: [] });

    // "você" é quem tem o seu e-mail
    const yours = Object.values(r.commits).find((c) => c.subject === "renomeia")!;
    expect(yours.author).toMatchObject({ kind: "person", you: true });
  });

  it("desfaz só um trecho e grava isso como commit", async () => {
    const base = git("rev-parse", "HEAD");
    writeFileSync(join(repo, "app.ts"), ["UM", "dois", "tres", "quatro", "cinco", "seis", "sete", "oito", "nove", "DEZ", ""].join("\n"));
    writeFileSync(join(repo, "novo.ts"), "x\n");
    commitAs("Eu", "eu@exemplo.com", `malha: dev\n\n${agentTrailers("Dev", "dev")}`);

    const r = await reviewRange(repo, base, "HEAD");
    const app = r.files.find((f) => f.path === "app.ts")!;
    expect(app.hunks).toHaveLength(2); // linha 1 e linha 10, longe uma da outra
    await rejectHunk(repo, app, 1, "malha: trecho rejeitado");
    expect(readFileSync(join(repo, "app.ts"), "utf8").split("\n")).toEqual(["UM", "dois", "tres", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez", ""]);

    // Arquivo novo inteiro rejeitado: some
    const novo = (await reviewRange(repo, base, "HEAD")).files.find((f) => f.path === "novo.ts")!;
    await rejectHunk(repo, novo, 0, "malha: trecho rejeitado");
    expect(existsSync(join(repo, "novo.ts"))).toBe(false);
    expect(git("status", "--porcelain")).toBe("");
    expect(git("log", "-1", "--format=%an")).toBe("Eu");
  });

  it("lê patch e blame do git", () => {
    const files = parsePatch(
      ["diff --git a/x.ts b/x.ts", "index 1..2 100644", "--- a/x.ts", "+++ b/x.ts", "@@ -1,2 +1,2 @@", " a", "-b", "+B", "\\ No newline at end of file", ""].join("\n"),
    );
    expect(files[0]).toMatchObject({ path: "x.ts", additions: 1, deletions: 1 });
    expect(files[0]!.hunks[0]!.lines).toEqual([
      { kind: "ctx", old: 1, new: 1, text: "a" },
      { kind: "del", old: 2, text: "b" },
      { kind: "add", new: 2, text: "B" },
    ]);
    expect(hunkPatch(files[0]!, files[0]!.hunks[0]!)).toContain("\\ No newline at end of file");
    const sha = "a".repeat(40);
    const old = "b".repeat(40);
    expect(parseBlame([`${sha} 1 1 1`, "author X", "\tlinha", `${old} 2 2 1`, "boundary", "\tvelha"].join("\n"))).toEqual(new Map([[1, sha]]));
  });
});
