import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { markAfter, markBefore, requestChanges, undoRequest } from "./restore";

let repo: string;
const g = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
const write = (f: string, text: string) => writeFileSync(join(repo, f), text);
const read = (f: string) => readFileSync(join(repo, f), "utf8");

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "malha-restore-"));
  g("init", "-q", "-b", "main");
  g("config", "user.email", "voce@exemplo.com");
  g("config", "user.name", "Você");
  g("config", "core.autocrlf", "false");
  write("a.txt", "a1\n");
  write("b.txt", "b1\n");
  write(".gitignore", "ignorado/\n");
  g("add", "-A");
  g("commit", "-q", "-m", "inicio");
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

const RUN = "11111111-2222-3333-4444-555555555555";

// Cada teste roda vários comandos git: com a suíte inteira em paralelo, passa dos 5 s padrão.
describe("ponto de restauração de um pedido", { timeout: 30_000 }, () => {
  it("desfaz o que o pedido mudou (editado, criado e apagado) sem tocar no HEAD, no índice nem no que você já tinha mudado", async () => {
    write("b.txt", "b-meu\n"); // mudança sua, antes do pedido
    const head = g("rev-parse", "HEAD");
    expect(await markBefore(repo, RUN)).toBe(true);
    // o pedido
    write("a.txt", "a2\n");
    write("novo.txt", "n\n");
    rmSync(join(repo, "b.txt"));
    expect(await markAfter(repo, RUN)).toBe(true);

    const info = await requestChanges(repo, RUN);
    expect(info?.canUndo).toBe(true);
    expect(info?.changes?.files.map((f) => f.path).sort()).toEqual(["a.txt", "b.txt", "novo.txt"]);

    const r = await undoRequest(repo, RUN);
    expect(r.kept).toEqual([]);
    expect(r.restored.sort()).toEqual(["a.txt", "b.txt", "novo.txt"]);
    expect(read("a.txt")).toBe("a1\n");
    expect(read("b.txt")).toBe("b-meu\n"); // volta ao que era antes do pedido, não ao commit
    expect(existsSync(join(repo, "novo.txt"))).toBe(false);
    expect(g("rev-parse", "HEAD")).toBe(head);
    expect(g("diff", "--cached", "--name-only")).toBe("");
    expect((await requestChanges(repo, RUN))?.undone).toBe(true);
    await expect(undoRequest(repo, RUN)).rejects.toThrow(/já foi desfeito/);
  });

  it("arquivo que mudou de novo depois do pedido fica como está", async () => {
    await markBefore(repo, RUN);
    write("a.txt", "a2\n");
    write("b.txt", "b2\n");
    await markAfter(repo, RUN);
    write("a.txt", "a3 seu\n"); // você mexeu depois
    const r = await undoRequest(repo, RUN);
    expect(r).toEqual({ restored: ["b.txt"], kept: ["a.txt"] });
    expect(read("a.txt")).toBe("a3 seu\n");
    expect(read("b.txt")).toBe("b1\n");
  });

  it("não cria refs visíveis nas branches e recusa id estranho", async () => {
    await markBefore(repo, RUN);
    expect(g("branch", "--list")).toBe("* main");
    expect(g("for-each-ref", "--format=%(refname)", "refs/malha/")).toBe(`refs/malha/restore/${RUN}`);
    await expect(undoRequest(repo, "../../HEAD")).rejects.toThrow(/inválido/);
  });

  it("fora do git: não há ponto de restauração", async () => {
    const plain = mkdtempSync(join(tmpdir(), "malha-plain-"));
    try {
      expect(await markBefore(plain, RUN)).toBe(false);
      expect(await requestChanges(plain, RUN)).toBeNull();
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });
});
