import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectPacks, EditorServer, editorUrl, fixWatcher, folderParam, isEditorOrigin } from "./editor";

describe("pacotes sugeridos pela pasta", () => {
  it("sugere .NET por .sln/.csproj, JS por package.json (com Tailwind só se for dependência) e Python por pyproject", () => {
    const packs = detectPacks({
      files: ["Loja.sln", "web/package.json", "api/pyproject.toml"],
      packages: [{ path: "web/package.json", json: { dependencies: { react: "19" }, devDependencies: { tailwindcss: "4" } } }],
    });
    expect(packs.map((p) => p.def.id)).toEqual(["dotnet", "js", "python"]);
    expect(packs[0]!.reason).toBe("achei Loja.sln");
    expect(packs[1]!.reason).toBe("achei web/package.json com React");
    expect(packs[1]!.def.extensions.map((e) => e.id)).toContain("bradlc.vscode-tailwindcss");
    expect(packs[0]!.def.extensions.map((e) => e.id)).not.toContain("ms-dotnettools.csharp");
  });
  it("sem nada reconhecível, nenhum pacote; sem Tailwind, não sugere a extensão dele", () => {
    expect(detectPacks({ files: ["LEIAME.txt"], packages: [] })).toEqual([]);
    const js = detectPacks({ files: ["package.json"], packages: [{ path: "package.json", json: { dependencies: { express: "5" } } }] });
    expect(js[0]!.def.extensions.map((e) => e.id)).not.toContain("bradlc.vscode-tailwindcss");
    expect(js[0]!.reason).toBe("achei package.json");
  });
  it("package.json quebrado não derruba a sugestão", () => {
    expect(detectPacks({ files: ["package.json"], packages: [{ path: "package.json", json: null }] })[0]!.def.id).toBe("js");
  });
});

describe("endereço do editor", () => {
  it("a pasta vai como caminho de URI, com barras normais", () => {
    if (process.platform === "win32") expect(folderParam("C:\\proj\\loja")).toBe("/C:/proj/loja");
    else expect(folderParam("/home/x/loja")).toBe("/home/x/loja");
  });
  it("monta a URL só em 127.0.0.1, com o token e a pasta codificados", () => {
    const url = new URL(editorUrl(4100, "a b&c", process.platform === "win32" ? "C:\\proj\\minha loja" : "/proj/minha loja"));
    expect(url.host).toBe("127.0.0.1:4100");
    expect(url.searchParams.get("tkn")).toBe("a b&c");
    expect(url.searchParams.get("folder")).toMatch(/\/proj\/minha loja$/);
  });
  it("só a mesma origem conta como o editor", () => {
    expect(isEditorOrigin("http://127.0.0.1:4100/x", 4100)).toBe(true);
    expect(isEditorOrigin("http://127.0.0.1:4101/x", 4100)).toBe(false);
    expect(isEditorOrigin("http://localhost:4100/x", 4100)).toBe(false);
    expect(isEditorOrigin("https://127.0.0.1:4100/x", 4100)).toBe(false);
    expect(isEditorOrigin("http://127.0.0.1:4100/x", null)).toBe(false);
    expect(isEditorOrigin("não é url", 4100)).toBe(false);
  });
});

describe("vigia de arquivos do editor", () => {
  it("corrige a linha da pasta das extensões uma vez, e o resto do arquivo fica igual", async () => {
    const dir = mkdtempSync(join(tmpdir(), "malha-editor-"));
    const file = join(dir, "out", "server-main.js");
    try {
      mkdirSync(join(dir, "out"));
      writeFileSync(file, 'a("$&");x=Zt(this.env.extensionsPath,"**");b()');
      expect(await fixWatcher(dir)).toBe(true);
      const js = readFileSync(file, "utf8");
      expect(js).toBe('a("$&");x=Zt(this.env.extensionsPath.replace(/\\\\/g,"/"),"**");b()');
      expect(await fixWatcher(dir)).toBe(false);
      expect(readFileSync(file, "utf8")).toBe(js);
      expect(readdirSync(join(dir, "out"))).toEqual(["server-main.js"]);
      // O trecho trocado é JavaScript válido e vira as barras.
      const env = { extensionsPath: "C:\\a\\ext" };
      expect(new Function("env", "Zt", `return ${js.match(/Zt\(.*"\*\*"\)/)![0].replace("this.env", "env")}`)(env, (a: string, b: string) => `${a}/${b}`)).toBe("C:/a/ext/**");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("editor que sobrou de um travamento", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const TOKEN = "a".repeat(48);
  /** Um processo qualquer no lugar do editor, e a anotação dele. */
  const setup = () => {
    const root = mkdtempSync(join(tmpdir(), "malha-editor-"));
    dirs.push(root);
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    writeFileSync(join(root, "rodando.json"), JSON.stringify({ pid: child.pid, port: 4999, token: TOKEN }));
    const gone = new Promise<void>((ok) => child.once("exit", () => ok()));
    return { root, child, gone };
  };
  const close = (s: EditorServer) => (s as unknown as { closeLeftover(): Promise<void> }).closeLeftover();

  it("fecha o processo anotado quando ele ainda responde com a chave anotada", async () => {
    const { root, gone } = setup();
    const urls: string[] = [];
    const fake = (async (url: string) => (urls.push(url), { status: 302 })) as unknown as typeof fetch;
    await close(new EditorServer(root, undefined, fake));
    await gone;
    expect(urls).toEqual([`http://127.0.0.1:4999/?tkn=${TOKEN}`]);
    expect(existsSync(join(root, "rodando.json"))).toBe(false);
  });

  it("não mexe no processo se a porta não for mais do editor (pid reaproveitado)", async () => {
    const { root, child } = setup();
    const fake = (async () => ({ status: 403 })) as unknown as typeof fetch;
    await close(new EditorServer(root, undefined, fake));
    expect(child.exitCode).toBeNull();
    expect(child.kill()).toBe(true);
  });
});
