import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { commitAll, createRunWorktree, discardRunWorktree, gitIsolation, integrateRunWorktree, repoRoot } from "./worktree.js";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8" }).trim();

let base: string;
let repo: string;
let root: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "malha-wt-"));
  repo = join(base, "repo");
  root = join(base, "worktrees");
  execFileSync("git", ["init", "-q", repo]);
  // Fixa as quebras de linha no repositório de teste (o git do Windows costuma ter autocrlf global ligado,
  // o que faria o conteúdo lido de volta variar entre LF e CRLF); vale também para os worktrees.
  git(repo, "config", "core.autocrlf", "false");
  writeFileSync(join(repo, "a.txt"), "linha 1\nlinha 2\nlinha 3\n");
  writeFileSync(join(repo, "b.txt"), "b\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "inicial");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe("createRunWorktree", () => {
  it("cria worktree e branch próprios sem tocar na pasta original", async () => {
    writeFileSync(join(repo, "sujeira.txt"), "não rastreado do usuário");
    const before = git(repo, "status", "--porcelain");
    const info = await createRunWorktree({ cwd: repo, root, runId: "abcdef12-0000" });

    expect(info.branch).toBe("malha/run-abcdef12");
    expect(existsSync(join(info.path, "a.txt"))).toBe(true);
    expect(existsSync(join(info.path, "sujeira.txt"))).toBe(false); // parte do HEAD, não da pasta suja
    expect(info.baseCommit).toBe(git(repo, "rev-parse", "HEAD"));
    expect(git(repo, "status", "--porcelain")).toBe(before);
    expect(git(repo, "branch", "--list", "malha/*")).toContain("malha/run-abcdef12");
  });

  it("recusa pasta que não é repositório e repositório sem commits", async () => {
    const plain = join(base, "plain");
    execFileSync("git", ["init", "-q", plain]);
    await expect(createRunWorktree({ cwd: plain, root, runId: "r1" })).rejects.toThrow(/ainda não tem commits/);
    await expect(createRunWorktree({ cwd: base, root, runId: "r1" })).rejects.toThrow(/não é um repositório git/);
  });

  it("repoRoot acha a raiz do repositório a partir de uma subpasta e devolve null fora de um", async () => {
    const sub = join(repo, "src", "deep");
    execFileSync("git", ["-C", repo, "status"]);
    writeFileSync(join(repo, "keep.txt"), "x");
    execFileSync(process.execPath, ["-e", `require('fs').mkdirSync(${JSON.stringify(sub)}, { recursive: true })`]);
    expect(await repoRoot(sub)).toBe(repoRootNormalized(repo));
    expect(await repoRoot(base)).toBeNull();
  });
});

function repoRootNormalized(p: string) {
  return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: p, encoding: "utf8" }).trim().replaceAll("/", "\\").replace(/^([a-z]):/, (_, d: string) => `${d.toUpperCase()}:`);
}

describe("commitAll", () => {
  it("commita arquivos novos e alterados; sem mudança não cria commit", async () => {
    const info = await createRunWorktree({ cwd: repo, root, runId: "r2" });
    expect(await commitAll(info.path, "nada")).toBe(false);

    writeFileSync(join(info.path, "novo.txt"), "oi\n");
    writeFileSync(join(info.path, "a.txt"), "mudou\n");
    expect(await commitAll(info.path, "malha: dev")).toBe(true);
    expect(git(info.path, "log", "-1", "--format=%s")).toBe("malha: dev");
    expect(git(info.path, "status", "--porcelain")).toBe("");
    expect(await commitAll(info.path, "de novo")).toBe(false);
  });
});

describe("integrateRunWorktree / discardRunWorktree", () => {
  it("integra o trabalho da run na branch atual do repositório", async () => {
    const info = await createRunWorktree({ cwd: repo, root, runId: "r3" });
    writeFileSync(join(info.path, "novo.txt"), "do agente\n");
    // sem commit manual: a integração commita o que estiver pendente

    const res = await integrateRunWorktree(info);
    expect(res.ok).toBe(true);
    expect(readFileSync(join(repo, "novo.txt"), "utf8")).toBe("do agente\n");
    expect(git(repo, "log", "-1", "--format=%s")).toContain("Malha: integra malha/run-r3");
    if (res.ok) expect(res.commit).toBe(git(repo, "rev-parse", "HEAD"));
  });

  it("em conflito, desfaz o merge e deixa o repositório limpo", async () => {
    const info = await createRunWorktree({ cwd: repo, root, runId: "r4" });
    writeFileSync(join(info.path, "a.txt"), "linha 1\nDO AGENTE\nlinha 3\n");
    await commitAll(info.path, "agente");
    writeFileSync(join(repo, "a.txt"), "linha 1\nDO USUARIO\nlinha 3\n");
    git(repo, "commit", "-q", "-am", "usuário mexeu na mesma linha");

    const res = await integrateRunWorktree(info);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.conflicts).toEqual(["a.txt"]);
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toContain("DO USUARIO");
  });

  it("descarta worktree e branch, e é seguro repetir", async () => {
    const info = await createRunWorktree({ cwd: repo, root, runId: "r5" });
    await discardRunWorktree(info);
    expect(existsSync(info.path)).toBe(false);
    expect(git(repo, "branch", "--list", "malha/*")).toBe("");
    await expect(discardRunWorktree(info)).resolves.toBeUndefined();
  });
});

describe("gitIsolation (ramos)", () => {
  it("dois ramos em arquivos diferentes mesclam sem conflito e os worktrees somem", async () => {
    const run = await createRunWorktree({ cwd: repo, root, runId: "r6" });
    const a = await gitIsolation.create(run.path, "a");
    const b = await gitIsolation.create(run.path, "b");
    writeFileSync(join(a.cwd, "do-a.txt"), "A\n");
    writeFileSync(join(b.cwd, "do-b.txt"), "B\n");
    await gitIsolation.commit(a.cwd, "a");
    await gitIsolation.commit(b.cwd, "b");

    expect(await gitIsolation.merge(run.path, a.ref)).toEqual({ ok: true, conflicts: [] });
    expect(await gitIsolation.merge(run.path, b.ref)).toEqual({ ok: true, conflicts: [] });
    expect(existsSync(join(run.path, "do-a.txt")) && existsSync(join(run.path, "do-b.txt"))).toBe(true);

    await gitIsolation.remove(a);
    await gitIsolation.remove(b);
    expect(existsSync(a.cwd) || existsSync(b.cwd)).toBe(false);
    expect(git(repo, "branch", "--list", "malha/br/*")).toBe("");
  });

  it("dois ramos na mesma linha: o segundo conflita, o merge é desfeito e o primeiro permanece", async () => {
    const run = await createRunWorktree({ cwd: repo, root, runId: "r7" });
    const a = await gitIsolation.create(run.path, "a");
    const b = await gitIsolation.create(run.path, "b");
    writeFileSync(join(a.cwd, "a.txt"), "linha 1\nA\nlinha 3\n");
    writeFileSync(join(b.cwd, "a.txt"), "linha 1\nB\nlinha 3\n");
    await gitIsolation.commit(a.cwd, "a");
    await gitIsolation.commit(b.cwd, "b");

    expect((await gitIsolation.merge(run.path, a.ref)).ok).toBe(true);
    const second = await gitIsolation.merge(run.path, b.ref);
    expect(second.ok).toBe(false);
    expect(second.conflicts).toEqual(["a.txt"]);
    expect(git(run.path, "status", "--porcelain")).toBe(""); // sem marcadores de conflito
    expect(readFileSync(join(run.path, "a.txt"), "utf8")).toBe("linha 1\nA\nlinha 3\n");
  });

  it("os ramos partem do que o worktree da run já tinha commitado", async () => {
    const run = await createRunWorktree({ cwd: repo, root, runId: "r8" });
    writeFileSync(join(run.path, "antes-do-fork.txt"), "x\n");
    await gitIsolation.commit(run.path, "antes");
    const a = await gitIsolation.create(run.path, "a");
    expect(existsSync(join(a.cwd, "antes-do-fork.txt"))).toBe(true);
  });
});

describe("dependências no worktree", () => {
  it("liga as pastas ignoradas (node_modules), não as commita e as desfaz sem apagar as originais", async () => {
    writeFileSync(join(repo, ".gitignore"), "node_modules/\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "ignora deps");
    mkdirSync(join(repo, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(repo, "node_modules", "pkg", "index.js"), "module.exports = 1;\n");
    // Pasta não ignorada com nome de dependência: não deve ser ligada (iria para o commit).
    mkdirSync(join(repo, "sub", "venv"), { recursive: true });
    writeFileSync(join(repo, "sub", "keep.txt"), "x\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "sub");

    const info = await createRunWorktree({ cwd: repo, root, runId: "dep00001-0000" });
    expect(readFileSync(join(info.path, "node_modules", "pkg", "index.js"), "utf8")).toContain("module.exports");
    expect(existsSync(join(info.path, "sub", "venv"))).toBe(false);

    writeFileSync(join(info.path, "novo.txt"), "n\n");
    await commitAll(info.path, "teste");
    expect(git(info.path, "show", "--name-only", "--format=", "HEAD")).toBe("novo.txt");

    await discardRunWorktree(info);
    expect(existsSync(info.path)).toBe(false);
    expect(readFileSync(join(repo, "node_modules", "pkg", "index.js"), "utf8")).toContain("module.exports");
  });
});
