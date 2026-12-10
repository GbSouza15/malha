import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { linkDeps } from "./deps.js";
import { abortMerge, finishMerge, parseConflicts, previewMerge, readConflicts, resolveConflict, startMerge, undoMerge } from "./merge.js";

let base: string;
let repo: string;
const git = (...args: string[]) => execFileSync("git", ["-c", "core.autocrlf=false", ...args], { cwd: repo, encoding: "utf8" }).trim();
const commit = (m: string) => (git("add", "-A"), git("-c", "commit.gpgsign=false", "commit", "-q", "--no-verify", "-m", m));

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "malha-merge-"));
  repo = join(base, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git("config", "core.autocrlf", "false");
  git("config", "user.name", "Eu");
  git("config", "user.email", "eu@x");
  writeFileSync(join(repo, "a.txt"), "um\ndois\ntres\n");
  writeFileSync(join(repo, "b.txt"), "b\n");
  commit("inicial");
  git("checkout", "-q", "-b", "feature");
  writeFileSync(join(repo, "a.txt"), "um\nDOIS (feature)\ntres\n");
  writeFileSync(join(repo, "c.txt"), "novo\n");
  commit("feature");
  git("checkout", "-q", "main");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe("merge", () => {
  it("prévia sem conflito, merge e desfazer, com a branch aberta na pasta", async () => {
    const p = await previewMerge(repo, "main", "feature");
    expect(p).toEqual({ clean: true, conflicts: [], files: ["a.txt", "c.txt"] });
    const s = await startMerge({ repo, target: "main", source: "feature", root: join(base, "wt"), id: "m1" });
    expect(await readConflicts(s)).toEqual([]);
    const before = git("rev-parse", "main");
    const done = await finishMerge(s, "Merge feature");
    expect(git("rev-parse", "main")).toBe(done.commit);
    expect(readFileSync(join(repo, "c.txt"), "utf8")).toBe("novo\n"); // a pasta acompanhou (fast-forward)
    expect(existsSync(s.path)).toBe(false);
    await undoMerge(repo, "main", done);
    expect(git("rev-parse", "main")).toBe(before);
    expect(existsSync(join(repo, "c.txt"))).toBe(false);
  });

  it("conflito: mostra minha, base e deles; resolve bloco a bloco e conclui", async () => {
    writeFileSync(join(repo, "a.txt"), "um\nDOIS (main)\ntres\n");
    commit("main muda a mesma linha");
    const p = await previewMerge(repo, "main", "feature");
    expect(p.clean).toBe(false);
    expect(p.conflicts).toEqual(["a.txt"]);
    const s = await startMerge({ repo, target: "main", source: "feature", root: join(base, "wt"), id: "m2" });
    const [f] = await readConflicts(s);
    expect(f!.path).toBe("a.txt");
    expect(f!.resolved).toBe(false);
    expect(f!.segments).toEqual([
      { kind: "text", lines: ["um"] },
      { kind: "conflict", ours: ["DOIS (main)"], base: ["dois"], theirs: ["DOIS (feature)"] },
      { kind: "text", lines: ["tres", ""] },
    ]);
    await expect(finishMerge(s, "x")).rejects.toThrow(/falta resolver 1/);
    await expect(resolveConflict(s, "a.txt", { content: "<<<<<<< a\nx\n=======\ny\n>>>>>>> b\n" })).rejects.toThrow(/marcadores/);
    // Uma pasta irmã cujo nome começa igual continua fora do merge
    await expect(resolveConflict(s, `../${basename(s.path)}-2/x.txt`, { content: "x" })).rejects.toThrow(/fora do merge/);
    await expect(resolveConflict(s, "../x.txt", { content: "x" })).rejects.toThrow(/fora do merge/);
    await resolveConflict(s, "a.txt", { content: "um\nDOIS (main + feature)\ntres\n" });
    const done = await finishMerge(s, "Merge feature");
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("um\nDOIS (main + feature)\ntres\n");
    expect(git("log", "-1", "--format=%P").split(" ")).toHaveLength(2); // commit de merge de verdade
    expect(done.backupRef).toMatch(/^refs\/malha\/backup\/main-/);
  });

  it("branch de destino fechada: só a referência anda; e cancelar não muda nada", async () => {
    git("checkout", "-q", "-b", "outra");
    const s = await startMerge({ repo, target: "main", source: "feature", root: join(base, "wt"), id: "m3" });
    await abortMerge(s);
    expect(git("rev-parse", "main")).toBe(git("rev-parse", "outra"));
    const s2 = await startMerge({ repo, target: "main", source: "feature", root: join(base, "wt"), id: "m4" });
    const done = await finishMerge(s2, "Merge feature");
    expect(git("rev-parse", "main")).toBe(done.commit);
    expect(git("rev-parse", "--abbrev-ref", "HEAD")).toBe("outra"); // sua pasta continua onde estava
  });

  it("desistir não apaga as dependências de verdade ligadas na cópia", async () => {
    mkdirSync(join(repo, "node_modules", "pacote"), { recursive: true });
    writeFileSync(join(repo, "node_modules", "pacote", "index.js"), "x");
    writeFileSync(join(repo, ".gitignore"), "node_modules\n");
    commit("ignora dependências");
    const s = await startMerge({ repo, target: "main", source: "feature", root: join(base, "wt"), id: "m9" });
    await linkDeps(repo, s.path);
    expect(existsSync(join(s.path, "node_modules", "pacote", "index.js"))).toBe(true);
    await abortMerge(s);
    expect(existsSync(s.path)).toBe(false);
    expect(readFileSync(join(repo, "node_modules", "pacote", "index.js"), "utf8")).toBe("x");
  });

  it("escolher a versão inteira de um arquivo", async () => {
    writeFileSync(join(repo, "a.txt"), "um\nDOIS (main)\ntres\n");
    commit("main");
    const s = await startMerge({ repo, target: "main", source: "feature", root: join(base, "wt"), id: "m5" });
    await resolveConflict(s, "a.txt", { take: "theirs" });
    await finishMerge(s, "Merge");
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("um\nDOIS (feature)\ntres\n");
  });

  it("lê marcadores no estilo diff3", () => {
    expect(parseConflicts("a\n<<<<<<< HEAD\nx\n||||||| base\nb\n=======\ny\n>>>>>>> f\nz")).toEqual([
      { kind: "text", lines: ["a"] },
      { kind: "conflict", ours: ["x"], base: ["b"], theirs: ["y"] },
      { kind: "text", lines: ["z"] },
    ]);
  });
});
