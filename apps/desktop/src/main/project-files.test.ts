import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { listProjectFiles, matchFiles } from "./project-files";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("arquivos do projeto para o @arquivo", () => {
  it("fora do git: varre a pasta pulando dependências, build e pastas ocultas", async () => {
    const root = mkdtempSync(join(tmpdir(), "malha-files-"));
    dirs.push(root);
    for (const d of ["src/lib", "node_modules/x", ".venv", "dist"]) mkdirSync(join(root, d), { recursive: true });
    for (const f of ["README.md", "src/index.ts", "src/lib/slug.ts", "node_modules/x/i.js", ".venv/a.py", "dist/out.js"]) writeFileSync(join(root, f), "");
    expect((await listProjectFiles(root)).sort()).toEqual(["README.md", "src/index.ts", "src/lib/slug.ts"]);
  });

  it("ordena: nome começando, nome contendo, caminho contendo; os mais curtos antes", () => {
    const files = ["src/lib/slugify.ts", "src/slug.ts", "docs/sobre-slug.md", "slugs/readme.md", "src/index.ts"];
    expect(matchFiles(files, "slug")).toEqual(["src/slug.ts", "src/lib/slugify.ts", "docs/sobre-slug.md", "slugs/readme.md"]);
    expect(matchFiles(files, "SRC\\LIB")).toEqual(["src/lib/slugify.ts"]);
    expect(matchFiles(files, "", 2)).toHaveLength(2);
  });
});
