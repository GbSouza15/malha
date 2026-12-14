import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gitWorkspace, MAX_PATCH_CHARS } from "./workspace.js";

const run = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "malha-ws-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function initRepo() {
  run(dir, "init", "-q");
  writeFileSync(join(dir, "a.txt"), "um\ndois\n");
  writeFileSync(join(dir, ".gitignore"), "ignorado.txt\n");
  run(dir, "add", "-A");
  run(dir, "commit", "-q", "-m", "inicial");
}

describe("gitWorkspace", () => {
  it("devolve null fora de um repositório git", async () => {
    expect(await gitWorkspace(dir).snapshot()).toBeNull();
  });

  it("detecta arquivos novos e alterados entre dois snapshots, com contagem de linhas", async () => {
    initRepo();
    const ws = gitWorkspace(dir);
    const before = await ws.snapshot();
    expect(before).toMatch(/^[0-9a-f]{40}/);

    writeFileSync(join(dir, "a.txt"), "um\ndois\ntres\n"); // +1
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "novo.js"), "export const x = 1;\nexport const y = 2;\n"); // novo, +2
    writeFileSync(join(dir, "ignorado.txt"), "não deve aparecer");
    const after = await ws.snapshot();

    const changes = await ws.diff(before!, after!);
    expect(changes).not.toBeNull();
    expect(changes!.files.map((f) => f.path).sort()).toEqual(["a.txt", "src/novo.js"]);
    expect(changes!.additions).toBe(3);
    expect(changes!.deletions).toBe(0);
    expect(changes!.patch).toContain("+tres");
    expect(changes!.patch).not.toContain("ignorado");
    expect(changes!.truncated).toBe(false);
  });

  it("devolve null quando nada mudou", async () => {
    initRepo();
    const ws = gitWorkspace(dir);
    const a = await ws.snapshot();
    const b = await ws.snapshot();
    expect(a).toBe(b);
    expect(await ws.diff(a!, b!)).toBeNull();
  });

  it("não mexe no índice nem no HEAD do usuário", async () => {
    initRepo();
    writeFileSync(join(dir, "solto.txt"), "não rastreado");
    writeFileSync(join(dir, "a.txt"), "alterado e não staged\n");
    const statusBefore = run(dir, "status", "--porcelain");
    const headBefore = run(dir, "rev-parse", "HEAD");

    await gitWorkspace(dir).snapshot();

    expect(run(dir, "status", "--porcelain")).toBe(statusBefore);
    expect(run(dir, "rev-parse", "HEAD")).toBe(headBefore);
    expect(statusBefore).toContain("?? solto.txt"); // continua não rastreado
  });

  it("funciona em repositório sem nenhum commit", async () => {
    run(dir, "init", "-q");
    const ws = gitWorkspace(dir);
    const before = await ws.snapshot();
    writeFileSync(join(dir, "novo.txt"), "oi\n");
    const changes = await ws.diff(before!, (await ws.snapshot())!);
    expect(changes?.files.map((f) => f.path)).toEqual(["novo.txt"]);
  });

  it("marca arquivos binários e corta patches enormes", async () => {
    initRepo();
    const ws = gitWorkspace(dir);
    const before = await ws.snapshot();
    writeFileSync(join(dir, "img.bin"), Buffer.from([0, 1, 2, 3, 0, 255, 0, 7]));
    writeFileSync(join(dir, "grande.txt"), "linha longa para encher o patch\n".repeat(12_000));
    const changes = await ws.diff(before!, (await ws.snapshot())!);
    expect(changes!.files.find((f) => f.path === "img.bin")?.binary).toBe(true);
    expect(changes!.truncated).toBe(true);
    expect(changes!.patch.length).toBe(MAX_PATCH_CHARS);
  });
});

describe("gitWorkspace: a foto parte do índice do repositório", () => {
  it("é a mesma árvore que partir do HEAD, com coisas no stage, arquivos apagados e novos", async () => {
    initRepo();
    writeFileSync(join(dir, "b.txt"), "b\n");
    run(dir, "add", "b.txt");
    run(dir, "commit", "-q", "-m", "b");
    // No stage uma versão, na pasta outra; um arquivo novo no stage e depois apagado; um apagado da pasta; um novo.
    writeFileSync(join(dir, "a.txt"), "stage\n");
    run(dir, "add", "a.txt");
    writeFileSync(join(dir, "a.txt"), "pasta\n");
    writeFileSync(join(dir, "c.txt"), "c\n");
    run(dir, "add", "c.txt");
    rmSync(join(dir, "c.txt"));
    rmSync(join(dir, "b.txt"));
    writeFileSync(join(dir, "d.txt"), "d\n");
    writeFileSync(join(dir, "ignorado.txt"), "fora");

    const tree = await gitWorkspace(dir).snapshot();
    const files = run(dir, "ls-tree", "-r", "--name-only", tree!).trim().split("\n");
    expect(files.sort()).toEqual([".gitignore", "a.txt", "d.txt"]);
    expect(run(dir, "show", `${tree}:a.txt`)).toBe("pasta\n");
    // O índice da pessoa não muda.
    expect(run(dir, "diff", "--cached", "--name-only").trim().split("\n").sort()).toEqual(["a.txt", "c.txt"]);
  });

  it("repositório sem nenhum commit nem add", async () => {
    run(dir, "init", "-q");
    writeFileSync(join(dir, "x.txt"), "x\n");
    const tree = await gitWorkspace(dir).snapshot();
    expect(run(dir, "ls-tree", "-r", "--name-only", tree!).trim()).toBe("x.txt");
  });

  it("numa subpasta do repositório", async () => {
    initRepo();
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub", "s.txt"), "s\n");
    const tree = await gitWorkspace(join(dir, "sub")).snapshot();
    expect(run(dir, "ls-tree", "-r", "--name-only", tree!).trim().split("\n").sort()).toEqual([".gitignore", "a.txt", "sub/s.txt"]);
  });
});
