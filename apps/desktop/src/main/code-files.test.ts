import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkRelPath, readSessionFile, takeUserEditsNote, noteUserEdit, writeSessionFile } from "./code-files";

const run = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "malha-code-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("caminhos vindos da tela", () => {
  it("aceita relativos dentro da pasta", () => {
    expect(checkRelPath(dir, "src/a.ts").rel).toBe("src/a.ts");
    expect(checkRelPath(dir, "src\\a.ts").rel).toBe("src/a.ts");
  });
  it("recusa sair da pasta, absolutos, .git e lixo", () => {
    for (const bad of ["../x", "src/../../x", "/etc/passwd", "C:/Windows/x", "C:x", ".git/config", ".GIT/HEAD", "", "a//b", "./a", "a\0b", 3]) {
      expect(() => checkRelPath(dir, bad)).toThrow();
    }
  });
});

describe("abrir e salvar um arquivo da sessão", () => {
  it("antes (pela base) e agora; novo e apagado", async () => {
    run(dir, "init", "-q");
    writeFileSync(join(dir, "a.txt"), "um\n");
    writeFileSync(join(dir, "velho.txt"), "x\n");
    run(dir, "add", "-A");
    run(dir, "commit", "-qm", "i");
    const base = run(dir, "rev-parse", "HEAD");
    writeFileSync(join(dir, "a.txt"), "dois\n");
    writeFileSync(join(dir, "novo.txt"), "n\n");
    rmSync(join(dir, "velho.txt"));
    expect(await readSessionFile(dir, base, "a.txt")).toMatchObject({ before: "um\n", now: "dois\n", binary: false });
    expect(await readSessionFile(dir, base, "novo.txt")).toMatchObject({ before: null, now: "n\n" });
    expect(await readSessionFile(dir, base, "velho.txt")).toMatchObject({ before: "x\n", now: null });
  });

  it("numa subpasta do repositório, o antes é o do arquivo certo", async () => {
    run(dir, "init", "-q");
    mkdirSync(join(dir, "app"));
    writeFileSync(join(dir, "app", "a.txt"), "sub\n");
    writeFileSync(join(dir, "a.txt"), "raiz\n");
    run(dir, "add", "-A");
    run(dir, "commit", "-qm", "i");
    const base = run(dir, "rev-parse", "HEAD");
    expect((await readSessionFile(join(dir, "app"), base, "a.txt")).before).toBe("sub\n");
  });

  it("binário não abre para editar", async () => {
    writeFileSync(join(dir, "b.bin"), Buffer.from([1, 0, 2]));
    expect(await readSessionFile(dir, null, "b.bin")).toMatchObject({ binary: true, now: null });
  });

  it("salva só se o arquivo ainda está como você abriu", async () => {
    writeFileSync(join(dir, "a.txt"), "um\n");
    await writeSessionFile(dir, "a.txt", "editado\n", "um\n");
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("editado\n");
    await expect(writeSessionFile(dir, "a.txt", "outra\n", "um\n")).rejects.toThrow(/mudou/);
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("editado\n");
    // Um apagado volta (Desfazer de um arquivo que o time apagou).
    await writeSessionFile(dir, "volta.txt", "v\n", null);
    expect(readFileSync(join(dir, "volta.txt"), "utf8")).toBe("v\n");
  });

  it("não segue link para fora da pasta", async () => {
    const fora = mkdtempSync(join(tmpdir(), "malha-fora-"));
    try {
      writeFileSync(join(fora, "s.txt"), "segredo\n");
      try {
        symlinkSync(fora, join(dir, "link"), "junction");
      } catch {
        return; // sem permissão para criar links neste computador
      }
      await expect(readSessionFile(dir, null, "link/s.txt")).rejects.toThrow(/fora/);
      await expect(writeSessionFile(dir, "link/s.txt", "x", "segredo\n")).rejects.toThrow(/fora/);
      expect(readFileSync(join(fora, "s.txt"), "utf8")).toBe("segredo\n");
    } finally {
      rmSync(fora, { recursive: true, force: true });
    }
  });
});

describe("suas edições vão no próximo pedido", () => {
  it("uma vez, e esvazia", () => {
    noteUserEdit("c1", "a.ts");
    noteUserEdit("c1", "a.ts");
    noteUserEdit("c1", "b.ts");
    const note = takeUserEditsNote("c1");
    expect(note).toContain("- a.ts\n- b.ts");
    expect(takeUserEditsNote("c1")).toBe("");
  });
});
