import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectAppCommand, isLocalUrl, localUrlOf, ProcManager, shellSpec } from "./proc";

const dirs: string[] = [];
const folder = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), "malha-proc-"));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("detectAppCommand", () => {
  it("usa o script de desenvolvimento, com o gerenciador do projeto", () => {
    expect(detectAppCommand(folder({ "package.json": JSON.stringify({ scripts: { build: "x", dev: "vite" } }), "pnpm-lock.yaml": "" }))).toBe("pnpm run dev");
    expect(detectAppCommand(folder({ "package.json": JSON.stringify({ scripts: { start: "node ." } }) }))).toBe("npm start");
    expect(detectAppCommand(folder({ "manage.py": "" }))).toBe("python manage.py runserver");
    expect(detectAppCommand(folder({ "package.json": JSON.stringify({ scripts: { test: "x" } }) }))).toBeNull();
  });
});

describe("endereço local", () => {
  it("acha o endereço que o servidor anuncia e só aceita a própria máquina", () => {
    expect(localUrlOf("  \u001b[32m➜\u001b[39m  Local:   http://localhost:5173/")).toBe("http://localhost:5173/");
    expect(localUrlOf("listening on http://0.0.0.0:3000.")).toBe("http://localhost:3000");
    expect(localUrlOf("docs em https://vite.dev")).toBeNull();
    expect(isLocalUrl("http://127.0.0.1:8000/admin")).toBe(true);
    expect(isLocalUrl("https://exemplo.com")).toBe(false);
    expect(isLocalUrl("file:///C:/x")).toBe(false);
  });

  it("o comando vai inteiro como um argumento do shell", () => {
    expect(shellSpec("npm test && echo ok", "win32")).toEqual({ file: "powershell.exe", args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "npm test && echo ok"] });
    expect(shellSpec("ls", "linux")).toEqual({ file: "/bin/sh", args: ["-c", "ls"] });
  });
});

describe("ProcManager", { timeout: 30_000 }, () => {
  it("guarda a saída, acha o endereço e avisa quando termina", async () => {
    const outputs: string[] = [];
    let finish: (code: number | null) => void = () => undefined;
    const done = new Promise<number | null>((resolve) => (finish = resolve));
    const m = new ProcManager({ output: (e) => outputs.push(...e.lines), exit: (e) => finish(e.exitCode) });
    const p = m.start({ projectId: "p", kind: "app", command: "node -e \"console.log('Local: http://localhost:5199/'); console.error('aviso')\"", cwd: folder({}) });
    expect(p.running).toBe(true);
    expect(await done).toBe(0);
    expect(outputs).toEqual(expect.arrayContaining(["Local: http://localhost:5199/", "aviso"]));
    const info = m.get(p.id)!;
    expect(info.url).toBe("http://localhost:5199/");
    expect(info.running).toBe(false);
    // Um app por projeto, mas um que terminou não conta.
    const again = m.start({ projectId: "p", kind: "app", command: "node -e 0", cwd: tmpdir() });
    m.stop(again.id);
  }, 30_000);

  it("para um processo que não termina sozinho", async () => {
    const exited = new Promise<void>((resolve) => {
      const m = new ProcManager({ output: () => undefined, exit: () => resolve() });
      const p = m.start({ projectId: "p", kind: "app", command: "node -e \"setInterval(() => {}, 1000)\"", cwd: tmpdir() });
      expect(() => m.start({ projectId: "p", kind: "app", command: "node -e 0", cwd: tmpdir() })).toThrow(/já está rodando/);
      setTimeout(() => m.stop(p.id), 500);
    });
    await exited;
  }, 30_000);

  it("recusa comando com quebra de linha", () => {
    const m = new ProcManager({ output: () => undefined, exit: () => undefined });
    expect(() => m.start({ projectId: "p", kind: "cmd", command: "echo a\nrm -rf /", cwd: "." })).toThrow(/comando inválido/);
  });
});
