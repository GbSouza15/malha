import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { McpRegistry, mcpSlug, probeMcp, windowsLauncher } from "./mcp";

const codec = (available = true) => ({
  isAvailable: () => available,
  encrypt: (s: string) => Buffer.from(`cifrado:${s}`),
  decrypt: (b: Buffer) => b.toString().replace(/^cifrado:/, ""),
});
const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "malha-mcp-test-"));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("cadastro de ferramentas externas", () => {
  it("guarda, cifra os segredos, não devolve valores e resolve para o runner", () => {
    const dir = tmp();
    const reg = new McpRegistry(dir, codec());
    const s = reg.save({ name: "Banco da Loja", transport: "stdio", command: "node", args: ["srv.js", " "], env: [{ key: "TOKEN", value: "segredo" }] });
    expect(s).toMatchObject({ id: "banco-da-loja", envKeys: ["TOKEN"], args: ["srv.js"] });
    expect(JSON.stringify(reg.list())).not.toContain("segredo");
    expect(readFileSync(join(dir, "mcp.json"), "utf8")).not.toContain("segredo");
    expect(reg.resolve(["banco-da-loja"], "linux")).toEqual([{ name: "banco-da-loja", transport: "stdio", command: "node", args: ["srv.js"], env: { TOKEN: "segredo" } }]);
    // Editar sem mandar o valor mantém o guardado; nome repetido ganha outro id
    reg.save({ id: s.id, name: "Banco da Loja", transport: "stdio", command: "node", args: ["srv2.js"], env: [{ key: "TOKEN" }] });
    expect(reg.resolve([s.id], "linux")[0]).toMatchObject({ args: ["srv2.js"], env: { TOKEN: "segredo" } });
    expect(reg.save({ name: "Banco da Loja", transport: "http", url: "https://x.com/mcp" }).id).toBe("banco-da-loja-2");
    expect(() => reg.resolve(["sumiu"])).toThrow(/apagada/);
    reg.remove(s.id);
    expect(reg.list().map((x) => x.id)).toEqual(["banco-da-loja-2"]);
  });

  it("confere o que chega", () => {
    const reg = new McpRegistry(tmp(), codec());
    expect(() => reg.save({ name: " ", transport: "stdio", command: "x" })).toThrow();
    expect(() => reg.save({ name: "a", transport: "stdio", command: "" })).toThrow(/comando/);
    expect(() => reg.save({ name: "a", transport: "http", url: "http://site.com" })).toThrow(/https/);
    expect(() => reg.save({ name: "a", transport: "stdio", command: "x", env: [{ key: "1 errado", value: "v" }] })).toThrow(/inválido/);
    expect(() => reg.save({ name: "a", transport: "stdio", command: "x", env: [{ key: "NOVA" }] })).toThrow(/valor/);
    expect(reg.save({ name: "local", transport: "http", url: "http://localhost:3000/mcp" }).url).toBe("http://localhost:3000/mcp");
  });

  it("sem cofre no sistema, guarda e avisa", () => {
    const reg = new McpRegistry(tmp(), codec(false));
    const s = reg.save({ name: "x", transport: "stdio", command: "node", env: [{ key: "K", value: "v" }] });
    expect(s.unencrypted).toBe(true);
    expect(reg.resolve(["x"], "linux")[0]).toMatchObject({ env: { K: "v" } });
  });

  it("nomes e o jeito de iniciar no Windows", () => {
    expect(mcpSlug("Navegador (Playwright)!")).toBe("navegador-playwright");
    expect(mcpSlug("Ação")).toBe("acao");
    expect(windowsLauncher("npx", ["-y", "pkg"], "win32")).toEqual({ command: "cmd", args: ["/c", "npx", "-y", "pkg"] });
    expect(windowsLauncher("C:\\bin\\tool.cmd", [], "win32")).toEqual({ command: "cmd", args: ["/c", "C:\\bin\\tool.cmd"] });
    expect(windowsLauncher("node", ["s.js"], "win32")).toEqual({ command: "node", args: ["s.js"] });
    expect(windowsLauncher("npx", ["pkg"], "linux")).toEqual({ command: "npx", args: ["pkg"] });
  });
});

describe("testar a ferramenta", () => {
  it("conversa com um servidor MCP de verdade e lista as ferramentas", async () => {
    const dir = tmp();
    const server = join(dir, "srv.mjs");
    writeFileSync(
      server,
      `import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
rl.on("line", (l) => {
  const m = JSON.parse(l);
  if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "t", version: "1" } } });
  else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "cotacao", description: "A cotação do dia", inputSchema: { type: "object" } }] } });
});`,
    );
    await expect(probeMcp({ name: "t", transport: "stdio", command: process.execPath, args: [server], env: {} })).resolves.toEqual([{ name: "cotacao", description: "A cotação do dia" }]);
  });

  it("explica quando o programa não existe ou fecha", async () => {
    await expect(probeMcp({ name: "t", transport: "stdio", command: "programa-que-nao-existe-123", args: [], env: {} }, 5000)).rejects.toThrow();
    await expect(probeMcp({ name: "t", transport: "stdio", command: process.execPath, args: ["-e", "process.exit(3)"], env: {} }, 5000)).rejects.toThrow(/fechou/);
  });
});
