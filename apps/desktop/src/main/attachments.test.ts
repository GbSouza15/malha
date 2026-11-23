import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { attachFromData, attachFromPath, checkAttachments, imagePreview, isInside, opensSafely, safeName } from "./attachments";

describe("anexos", () => {
  it("nome seguro: sem pastas nem caracteres proibidos", () => {
    expect(safeName("..\\..\\x/y:z*.png")).toBe("y_z_.png");
    expect(safeName("...")).toBe("anexo");
  });

  it("copia e grava dentro da pasta de anexos; o renderer só pode mandar o que está lá", async () => {
    const root = await mkdtemp(join(tmpdir(), "malha-anexos-"));
    const outside = await mkdtemp(join(tmpdir(), "malha-fora-"));
    await writeFile(join(outside, "nota.txt"), "oi");
    const a = await attachFromPath(root, join(outside, "nota.txt"));
    expect(isInside(root, a.path)).toBe(true);
    expect(a).toMatchObject({ name: "nota.txt", kind: "file", size: 2 });
    const b = await attachFromData(root, "colada.png", new Uint8Array([137, 80, 78, 71]));
    expect(b.kind).toBe("image");
    expect(await checkAttachments(root, [a, b])).toHaveLength(2);
    await expect(checkAttachments(root, [{ path: join(outside, "nota.txt") }])).rejects.toThrow(/fora da pasta/);
    await expect(checkAttachments(root, [{ path: join(root, "..", "x.txt") }])).rejects.toThrow(/fora da pasta/);
    expect(await checkAttachments(root, undefined)).toEqual([]);
  });

  it("prévia só de imagem; abrir direto só o que não roda nada", async () => {
    const dir = await mkdtemp(join(tmpdir(), "malha-prev-"));
    await writeFile(join(dir, "a.png"), new Uint8Array([1, 2, 3]));
    await writeFile(join(dir, "a.txt"), "x");
    expect(await imagePreview(join(dir, "a.png"))).toBe("data:image/png;base64,AQID");
    expect(await imagePreview(join(dir, "a.txt"))).toBeNull();
    expect(opensSafely("C:\\x\\relatorio.pdf")).toBe(true);
    expect(opensSafely("C:\\x\\instalar.BAT")).toBe(false);
    // Fora da lista do que é só para ver: mostra na pasta
    for (const f of ["ajuda.chm", "x.py", "a.msc", "b.html", "c.svg", "d.appref-ms", "sem-extensao"]) expect(opensSafely(`C:\\x\\${f}`)).toBe(false);
    expect(opensSafely("C:\\x\\FOTO.PNG")).toBe(true);
  });
});
