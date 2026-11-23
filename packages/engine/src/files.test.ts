import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { buildAgentPrompt } from "./executor.js";
import { fileRef, isInside, outputFiles, pathCandidates } from "./files.js";

describe("arquivos que a etapa entregou", () => {
  it("acha caminhos entre crases, em links e soltos no texto; ignora endereços da web", () => {
    const c = pathCandidates('Criei `docs/guia.md` e a [imagem](out/grafico.png). Veja também "C:\\proj\\a.txt", https://x.com/a.png e versão 2.');
    expect(c).toEqual(expect.arrayContaining(["docs/guia.md", "out/grafico.png", "C:\\proj\\a.txt"]));
    expect(c.some((x) => x.includes("https"))).toBe(false);
  });

  it("só entra o que existe; relativo à pasta da etapa; imagens mudadas entram mesmo sem serem citadas", async () => {
    const dir = await mkdtemp(join(tmpdir(), "malha-files-"));
    await mkdir(join(dir, "out"));
    await writeFile(join(dir, "out", "grafico.png"), "png");
    await writeFile(join(dir, "relatorio.md"), "# oi");
    await writeFile(join(dir, "foto.jpg"), "jpg");
    const files = await outputFiles("Pronto: `relatorio.md` e out/grafico.png. Não existe: sumiu.txt", dir, {
      files: [{ path: "foto.jpg", additions: 0, deletions: 0, binary: true }, { path: "src/a.ts", additions: 1, deletions: 0, binary: false }],
      additions: 1,
      deletions: 0,
      patch: "",
      truncated: false,
    });
    expect(files.map((f) => [f.name, f.kind])).toEqual([
      ["relatorio.md", "file"],
      ["grafico.png", "image"],
      ["foto.jpg", "image"],
    ]);
    expect(files[0]!.size).toBe(4);
  });

  it("só entrega arquivos de dentro da pasta da etapa (nem caminho absoluto de fora, nem ../)", async () => {
    const outside = await mkdtemp(join(tmpdir(), "malha-files-fora-"));
    await writeFile(join(outside, "segredo.txt"), "x");
    const dir = await mkdtemp(join(tmpdir(), "malha-files-"));
    await mkdir(join(dir, "sub"));
    await writeFile(join(dir, "sub", "ok.txt"), "ok");
    const rel = relative(dir, join(outside, "segredo.txt"));
    const files = await outputFiles(`Veja ${join(outside, "segredo.txt")}, \`${rel}\` e sub/ok.txt`, dir);
    expect(files.map((f) => f.name)).toEqual(["ok.txt"]);
    // Maiúsculas diferentes no Windows continuam dentro; uma pasta irmã com o mesmo prefixo, não.
    expect(isInside(join(sep, "proj"), join(sep, "proj", "a.txt"))).toBe(true);
    expect(isInside(join(sep, "proj"), join(sep, "proj-2", "a.txt"))).toBe(false);
    expect(isInside(join(sep, "proj"), join(sep, "proj"))).toBe(false);
    expect(isInside(join(sep, "proj"), join(sep, "proj", "..", "x"))).toBe(false);
    if (process.platform === "win32") expect(isInside("C:\\Proj", "c:\\proj\\a.txt")).toBe(true);
  });

  it("o prompt lista os anexos para o agente abrir", () => {
    const p = buildAgentPrompt("Analise", undefined, undefined, [fileRef("C:\\anexos\\1\\tela.png"), fileRef("C:\\anexos\\2\\dados.csv")]);
    expect(p).toContain("# Anexos");
    expect(p).toContain("- C:\\anexos\\1\\tela.png (imagem)");
    expect(p).toMatch(/^- C:\\anexos\\2\\dados\.csv$/m);
    expect(buildAgentPrompt("Analise", undefined, undefined)).not.toContain("Anexos");
  });
});
