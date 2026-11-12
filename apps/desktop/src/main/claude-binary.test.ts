import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveClaudeBinary } from "./claude-binary";

let res: string;
beforeEach(() => {
  res = mkdtempSync(join(tmpdir(), "malha-res-"));
});
afterEach(() => rmSync(res, { recursive: true, force: true }));

describe("resolveClaudeBinary", () => {
  it("app instalado: usa o binário que o instalador levou para resources/claude", () => {
    mkdirSync(join(res, "claude"));
    writeFileSync(join(res, "claude", "claude.exe"), "x");
    expect(resolveClaudeBinary({ packaged: true, resourcesPath: res, platform: "win32" })).toBe(join(res, "claude", "claude.exe"));
  });

  it("app instalado sem o binário: devolve undefined (o erro aparece ao executar, não ao abrir o app)", () => {
    expect(resolveClaudeBinary({ packaged: true, resourcesPath: res, platform: "win32" })).toBeUndefined();
  });

  it("nome do executável depende do sistema", () => {
    mkdirSync(join(res, "claude"));
    writeFileSync(join(res, "claude", "claude"), "x");
    expect(resolveClaudeBinary({ packaged: true, resourcesPath: res, platform: "linux" })).toBe(join(res, "claude", "claude"));
  });

  it("desenvolvimento: procura o pacote da plataforma em node_modules", () => {
    let asked = "";
    const found = resolveClaudeBinary({
      packaged: false,
      resourcesPath: res,
      platform: "win32",
      arch: "x64",
      resolveModule: (id) => ((asked = id), "C:/modulos/claude.exe"),
    });
    expect(asked).toBe("@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe");
    expect(found).toBe("C:/modulos/claude.exe");
  });

  it("desenvolvimento sem o pacote instalado: undefined", () => {
    expect(
      resolveClaudeBinary({
        packaged: false,
        resourcesPath: res,
        resolveModule: () => {
          throw new Error("not found");
        },
      }),
    ).toBeUndefined();
  });
});
