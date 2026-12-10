import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseGraph, type AgentNode } from "@malha/graph-schema";
import {
  buildCodexArgs,
  codexMcpArgs,
  codexMcpEnv,
  codexSpawnSpec,
  resolveNpmShim,
  buildCodexPrompt,
  codexCandidates,
  codexSandbox,
  CodexRunner,
  explainCodexError,
  parseCodexLine,
  parseCodexVersion,
  shortCommand,
  toCodexStatus,
  windowsSandboxMode,
} from "./index.js";

function node(extra: Record<string, unknown> = {}): AgentNode {
  const g = parseGraph({ version: 1, id: "g", name: "g", entry: "a", nodes: [{ id: "a", type: "agent", role: "dev", systemPrompt: "Implemente.", provider: "codex", ...extra }] });
  return g.nodes[0] as AgentNode;
}

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "malha-codex-test-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("achar o Codex", () => {
  it("olha o PATH e todas as versões que o app Codex instalou", () => {
    const local = tmp();
    const bin = join(local, "OpenAI", "Codex", "bin");
    mkdirSync(join(bin, "abc123"), { recursive: true });
    writeFileSync(join(bin, "codex.exe"), "");
    writeFileSync(join(bin, "abc123", "codex.exe"), "");
    const found = codexCandidates({ PATH: "", LOCALAPPDATA: local });
    expect(found).toEqual([join(bin, "codex.exe"), join(bin, "abc123", "codex.exe")]);
  });

  it("lê a versão", () => {
    expect(parseCodexVersion("codex-cli 0.166.0-alpha.6")).toEqual([0, 166, 0]);
    expect(parseCodexVersion("nada")).toBeNull();
  });
});

describe("comando", () => {
  it("esforço vira model_reasoning_effort; o Codex não tem max, então vai o xhigh", () => {
    const args = (effort?: string) => buildCodexArgs({ node: node(effort ? { effort } : {}), prompt: "x", cwd: "." }, "m");
    expect(args("high")).toEqual(expect.arrayContaining(["-c", 'model_reasoning_effort="high"']));
    expect(args("max")).toEqual(expect.arrayContaining(["-c", 'model_reasoning_effort="xhigh"']));
    expect(args().join(" ")).not.toContain("model_reasoning_effort");
  });

  it("compacta a conversa perto de 150 mil tokens", () => {
    expect(buildCodexArgs({ node: node(), prompt: "x", cwd: "." }, "m")).toEqual(expect.arrayContaining(["-c", "model_auto_compact_token_limit=150000"]));
  });

  it("sessão nova: JSON, sem a configuração pessoal, sandbox do bloco e prompt por stdin", () => {
    const args = buildCodexArgs({ node: node({ permissionMode: "auto" }), prompt: "SEGREDO", cwd: "." }, "gpt-x");
    expect(args).toEqual(["exec", "--json", "--skip-git-repo-check", "--ignore-user-config", "-m", "gpt-x", "-c", "model_auto_compact_token_limit=150000", "-c", 'sandbox_mode="workspace-write"', "--ephemeral", "-"]);
    expect(args.join(" ")).not.toContain("SEGREDO");
  });

  it("com memória, grava a sessão e depois continua", () => {
    expect(buildCodexArgs({ node: node(), prompt: "x", cwd: ".", session: {} }, undefined)).not.toContain("--ephemeral");
    const next = buildCodexArgs({ node: node(), prompt: "x", cwd: ".", session: { resume: "t-1" } }, "m");
    expect(next.slice(0, 2)).toEqual(["exec", "resume"]);
    expect(next.slice(-2)).toEqual(["t-1", "-"]);
  });

  it("o sandbox do Windows vem da configuração do usuário; sem ela, o que não pede administrador", () => {
    expect(windowsSandboxMode('model = "x"\n[windows]\nsandbox = "elevated"\n\n[features]\na = true\n')).toBe("elevated");
    expect(windowsSandboxMode('[windows]\nsandbox = "unelevated"\n')).toBe("unelevated");
    expect(windowsSandboxMode('[outra]\nsandbox = "elevated"\n')).toBe("unelevated");
    expect(windowsSandboxMode("")).toBe("unelevated");
    expect(buildCodexArgs({ node: node(), prompt: "x", cwd: "." }, "m", undefined, "elevated")).toEqual(expect.arrayContaining(["-c", 'windows.sandbox="elevated"']));
  });

  it("saída estruturada vai por arquivo", () => {
    expect(buildCodexArgs({ node: node(), prompt: "x", cwd: "." }, "m", "/t/s.json")).toEqual(expect.arrayContaining(["--output-schema", "/t/s.json"]));
  });

  it("o que o bloco permite vira o sandbox; quem não pode perguntar só lê", () => {
    expect(codexSandbox(node({ permissionMode: "auto" }))).toBe("workspace-write");
    expect(codexSandbox(node({ permissionMode: "acceptEdits" }))).toBe("workspace-write");
    expect(codexSandbox(node({ permissionMode: "plan" }))).toBe("read-only");
    expect(codexSandbox(node({ permissionMode: "manual" }))).toBe("read-only");
    expect(codexSandbox(node({ permissionMode: "dontAsk", allowedTools: ["Read"] }))).toBe("read-only");
    expect(codexSandbox(node({ permissionMode: "dontAsk", allowedTools: ["Read", "Edit"] }))).toBe("workspace-write");
    // Comandos do git que só leem (o Revisor) não dão escrita; um Bash livre ou outro comando dá.
    expect(codexSandbox(node({ permissionMode: "dontAsk", allowedTools: ["Read", "Bash(git diff:*)", "Bash(git log:*)"] }))).toBe("read-only");
    expect(codexSandbox(node({ permissionMode: "dontAsk", allowedTools: ["Read", "Bash(npm test:*)"] }))).toBe("workspace-write");
    expect(codexSandbox(node({ permissionMode: "dontAsk", allowedTools: ["Bash"] }))).toBe("workspace-write");
  });

  it("instruções lidas de outra pasta: o Codex não lê o AGENTS.md da cópia", () => {
    expect(buildCodexArgs({ node: node(), prompt: "x", cwd: "/rev", instructionsFrom: "/repo" }, "m")).toEqual(expect.arrayContaining(["-c", "project_doc_max_bytes=0"]));
    expect(buildCodexArgs({ node: node(), prompt: "x", cwd: "/rev" }, "m")).not.toContain("project_doc_max_bytes=0");
  });

  it("o papel vai na primeira mensagem; ao continuar, ele já sabe", () => {
    const first = buildCodexPrompt({ node: node(), prompt: "faça X", cwd: "." });
    expect(first).toMatch(/^Seu papel: dev\.\nImplemente\.\nRegra: .*confirmou\.\n\nfaça X$/);
    expect(buildCodexPrompt({ node: node(), prompt: "faça X", cwd: ".", session: { resume: "t" } })).toBe("faça X");
  });
});

describe("saída", () => {
  it("lê a sessão, as mensagens, os comandos, os arquivos e o fim", () => {
    expect(parseCodexLine('{"type":"thread.started","thread_id":"t-9"}').threadId).toBe("t-9");
    expect(parseCodexLine('{"type":"item.completed","item":{"type":"agent_message","text":"feito"}}')).toMatchObject({ message: "feito", progress: [{ kind: "text", text: "feito" }] });
    expect(parseCodexLine('{"type":"turn.completed","usage":{}}').done).toBe(true);
    expect(parseCodexLine('{"type":"turn.completed","usage":{"input_tokens":100,"cached_input_tokens":60,"output_tokens":9}}').usage).toEqual({ input: 40, output: 9, cacheRead: 60, cacheWrite: 0 });
    expect(parseCodexLine('{"type":"item.started","item":{"type":"command_execution","command":"npm test"}}').progress).toEqual([{ kind: "tool", text: "Bash npm test" }]);
    expect(parseCodexLine('{"type":"item.completed","item":{"type":"file_change","changes":[{"path":"a.js","kind":"update"}]}}').progress).toEqual([{ kind: "tool", text: "Edit a.js" }]);
    expect(parseCodexLine("lixo").progress).toEqual([]);
  });

  it("tira o PowerShell de fora do comando", () => {
    expect(shortCommand(`"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command 'type teste.txt'`)).toBe("type teste.txt");
    expect(shortCommand("npm   test")).toBe("npm test");
  });

  it("explica os erros da API em vez de mostrar JSON", () => {
    const raw = JSON.stringify({ type: "error", status: 400, error: { message: "The 'x' model is not supported when using Codex with a ChatGPT account." } });
    expect(explainCodexError(raw)).toMatch(/^The 'x' model .* Escolha outro modelo/);
    expect(explainCodexError("The 'y' model requires a newer version of Codex.")).toMatch(/npm install -g @openai\/codex/);
    expect(parseCodexLine(JSON.stringify({ type: "turn.failed", error: { message: raw } })).error).toContain("Escolha outro modelo");
  });
});

describe("conta e limites", () => {
  it("janela de 30 dias do plano Free e modelos visíveis", () => {
    const s = toCodexStatus(
      { account: { type: "chatgpt", planType: "free" } },
      { rateLimits: { primary: { usedPercent: 2, windowDurationMins: 43200, resetsAt: 1794925713 }, secondary: null, planType: "free" } },
      {
        data: [
          { id: "m1", displayName: "M1", description: "rápido", hidden: false, isDefault: true },
          { id: "oculto", hidden: true },
        ],
      },
    );
    expect(s).toEqual({
      signedIn: true,
      authType: "chatgpt",
      plan: "free",
      windows: [{ minutes: 43200, usedPercent: 2, resetsAt: new Date(1794925713000).toISOString() }],
      models: [{ id: "m1", name: "M1", description: "rápido", isDefault: true }],
    });
  });

  it("planos pagos têm 5 horas e semana; sem login, nada", () => {
    // Os níveis de cada modelo e o padrão; os que o Malha não conhece ("minimal") ficam de fora
    const withEfforts = toCodexStatus(null, null, {
      data: [{ id: "m", supportedReasoningEfforts: [{ reasoningEffort: "minimal" }, { reasoningEffort: "low" }, { reasoningEffort: "xhigh" }], defaultReasoningEffort: "low" }, { id: "sem" }],
    });
    expect(withEfforts.models[0]).toMatchObject({ efforts: ["low", "xhigh"], defaultEffort: "low" });
    expect(withEfforts.models[1]).not.toHaveProperty("efforts");
    const paid = toCodexStatus({ account: { type: "chatgpt", planType: "plus" } }, { rateLimits: { primary: { usedPercent: 10, windowDurationMins: 300 }, secondary: { usedPercent: 3, windowDurationMins: 10080 } } }, null);
    expect(paid.windows.map((w) => w.minutes)).toEqual([300, 10080]);
    expect(toCodexStatus(null, null, null)).toMatchObject({ signedIn: false, plan: null, windows: [], models: [] });
  });
});

describe("runner", () => {
  /** Um `codex` de mentira: anota os argumentos e o prompt e devolve o JSON que o de verdade devolve. */
  function fakeCodex(lines: string[]): { exe: string; log: string } {
    const dir = tmp();
    const log = join(dir, "log.json");
    writeFileSync(
      join(dir, "codex.js"),
      `const fs = require("fs"); let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
         fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), prompt: s }));
         for (const l of ${JSON.stringify(lines)}) console.log(l);
       });`,
    );
    const win = process.platform === "win32";
    const exe = join(dir, win ? "codex.cmd" : "codex");
    writeFileSync(exe, win ? `@node "%~dp0codex.js" %*\r\n` : `#!/bin/sh\nexec node "$(dirname "$0")/codex.js" "$@"\n`, { mode: 0o755 });
    return { exe, log };
  }

  it("roda, mostra os passos e devolve o texto e a sessão, sem custo em dólar", async () => {
    const { exe } = fakeCodex([
      '{"type":"thread.started","thread_id":"t-1"}',
      '{"type":"item.started","item":{"type":"command_execution","command":"npm test"}}',
      '{"type":"item.completed","item":{"type":"agent_message","text":"pronto"}}',
      '{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}',
    ]);
    const steps: string[] = [];
    const res = await new CodexRunner({ executable: exe, defaultModel: "m" }).run({ node: node(), prompt: "faça", cwd: tmp(), session: {}, onProgress: (p) => steps.push(p.text) });
    // Sem custo em dólar na assinatura, mas os tokens vêm do turn.completed
    expect(res).toEqual({ output: { text: "pronto" }, text: "pronto", costUsd: 0, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, sessionId: "t-1" });
    expect(steps).toEqual(["Bash npm test", "pronto"]);
  });

  it("erro da API vira uma falha explicada", async () => {
    const { exe } = fakeCodex(['{"type":"thread.started","thread_id":"t"}', JSON.stringify({ type: "turn.failed", error: { message: '{"error":{"message":"The \'x\' model is not supported when using Codex with a ChatGPT account."}}' } })]);
    await expect(new CodexRunner({ executable: exe, defaultModel: "m" }).run({ node: node(), prompt: "x", cwd: tmp() })).rejects.toThrow(/Escolha outro modelo/);
  });

  it("saída estruturada volta como dados", async () => {
    const { exe, log } = fakeCodex(['{"type":"item.completed","item":{"type":"agent_message","text":"{\\"aprovado\\":true}"}}', '{"type":"turn.completed"}']);
    const res = await new CodexRunner({ executable: exe, defaultModel: "m" }).run({ node: node({ outputSchema: { type: "object" } }), prompt: "x", cwd: tmp() });
    expect(res.output).toEqual({ aprovado: true });
    expect(JSON.parse(readFileSync(log, "utf8")).args).toContain("--output-schema");
  });

  it("agente do Codex não chama outros blocos (ainda)", async () => {
    await expect(new CodexRunner({ executable: "x", defaultModel: "m" }).run({ node: node(), prompt: "x", cwd: ".", tools: [{ name: "a", description: "", run: async () => "" }] })).rejects.toThrow(/não chamam outros blocos/);
  });
});

describe("anexos", () => {
  it("imagens vão junto com o pedido; os outros arquivos ele lê pelo caminho", () => {
    const args = buildCodexArgs({ node: node(), prompt: "x", cwd: ".", attachments: [
      { path: "C:/anexos/a/tela.png", name: "tela.png", kind: "image" as const },
      { path: "C:/anexos/b/dados.csv", name: "dados.csv", kind: "file" as const },
    ] }, undefined);
    expect(args.filter((a) => a === "-i")).toHaveLength(1);
    expect(args[args.indexOf("-i") + 1]).toBe("C:/anexos/a/tela.png");
    expect(args.at(-1)).toBe("-");
  });
});

describe("ferramentas externas (MCP) no Codex", () => {
  it("vão como configuração; os valores do ambiente só pelos nomes", () => {
    const servers = [
      { name: "banco", transport: "stdio" as const, command: "node", args: ["srv.js", "--x"], env: { TOKEN: "segredo" } },
      { name: "docs", transport: "http" as const, url: "https://mcp.exemplo.com/mcp", headers: {} },
    ];
    // Ligar é liberar: sem isto o Codex pede aprovação para cada chamada (e no exec recusa)
    expect(codexMcpArgs(servers)).toEqual([
      "-c",
      'mcp_servers.banco.default_tools_approval_mode="approve"',
      "-c",
      'mcp_servers.banco.command="node"',
      "-c",
      'mcp_servers.banco.args=["srv.js", "--x"]',
      "-c",
      'mcp_servers.banco.env_vars=["TOKEN"]',
      "-c",
      'mcp_servers.docs.default_tools_approval_mode="approve"',
      "-c",
      'mcp_servers.docs.url="https://mcp.exemplo.com/mcp"',
    ]);
    expect(codexMcpEnv(servers)).toEqual({ TOKEN: "segredo" });
  });

  it("cabeçalhos HTTP (tokens) vão pelo ambiente, nunca na linha de comando", () => {
    const servers = [
      { name: "banco", transport: "stdio" as const, command: "node", args: [], env: { TOKEN: "segredo" } },
      { name: "docs", transport: "http" as const, url: "https://mcp.exemplo.com/mcp", headers: { Authorization: "Bearer sk-secreto", "X-Org": "org-1" } },
    ];
    const args = codexMcpArgs(servers);
    expect(args.join(" ")).not.toContain("sk-secreto");
    expect(args.join(" ")).not.toContain("http_headers={ \"Authorization\" = \"Bearer");
    expect(args).toContain('mcp_servers.docs.env_http_headers={ "Authorization" = "MALHA_MCP_1_HEADER_0", "X-Org" = "MALHA_MCP_1_HEADER_1" }');
    expect(codexMcpEnv(servers)).toEqual({ TOKEN: "segredo", MALHA_MCP_1_HEADER_0: "Bearer sk-secreto", MALHA_MCP_1_HEADER_1: "org-1" });
  });
});

describe("rodar o Codex sem o cmd.exe interpretar os argumentos", () => {
  it("o shim do npm vira node + codex.js (com o node.exe do lado, se houver)", () => {
    const d = tmp();
    mkdirSync(join(d, "node_modules", "@openai", "codex", "bin"), { recursive: true });
    const entry = join(d, "node_modules", "@openai", "codex", "bin", "codex.js");
    writeFileSync(entry, "");
    const shim = join(d, "codex.cmd");
    writeFileSync(
      shim,
      '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n',
    );
    expect(resolveNpmShim(shim)).toEqual({ command: "node", args: [entry] });
    writeFileSync(join(d, "node.exe"), "");
    expect(resolveNpmShim(shim)).toEqual({ command: join(d, "node.exe"), args: [entry] });
    expect(codexSpawnSpec(shim, ["exec", "a&b.png"], "win32")).toEqual({ command: join(d, "node.exe"), args: [entry, "exec", "a&b.png"], verbatim: false });
    // .exe e fora do Windows: direto
    expect(codexSpawnSpec("C:/x/codex.exe", ["-i", "a&b.png"], "win32")).toEqual({ command: "C:/x/codex.exe", args: ["-i", "a&b.png"], verbatim: false });
    expect(codexSpawnSpec("/usr/bin/codex", ["-i", "a&b.png"], "linux")).toEqual({ command: "/usr/bin/codex", args: ["-i", "a&b.png"], verbatim: false });
  });

  it("um .cmd desconhecido passa pelo cmd.exe com cada argumento escapado", () => {
    const d = tmp();
    const other = join(d, "codex.cmd");
    writeFileSync(other, "@call outro.exe %*\r\n");
    expect(resolveNpmShim(other)).toBeNull();
    const spec = codexSpawnSpec(other, ["-i", "a&calc.png"], "win32");
    expect(spec.verbatim).toBe(true);
    expect(spec.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    expect(spec.args[3]).toContain("^^^&calc.png");
    expect(spec.args[3]).not.toMatch(/[^^]&calc/);
  });

  it.runIf(process.platform === "win32")("um anexo chamado a&echo…png chega intacto e o cmd.exe não executa nada", async () => {
    const d = tmp();
    const log = join(d, "log.json");
    writeFileSync(
      join(d, "codex.js"),
      `const fs = require("fs"); let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
         fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2) }));
         console.log('{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}');
         console.log('{"type":"turn.completed"}');
       });`,
    );
    // Não é o formato do npm: força o caminho do cmd.exe com escape
    writeFileSync(join(d, "codex.cmd"), `@set "X=%~dp0"\r\n@node "%X%codex.js" %*\r\n`);
    const cwd = tmp();
    const nasty = join(d, "a&echo PWNED>pwned.txt&%PATH%^!x!.png");
    const res = await new CodexRunner({ executable: join(d, "codex.cmd"), defaultModel: "m" }).run({
      node: node(),
      prompt: "x",
      cwd,
      attachments: [{ path: nasty, name: "a.png", kind: "image" as const }],
    });
    expect(res.text).toBe("ok");
    const { args } = JSON.parse(readFileSync(log, "utf8")) as { args: string[] };
    expect(args[args.indexOf("-i") + 1]).toBe(nasty);
    expect(existsSync(join(cwd, "pwned.txt"))).toBe(false);
  });
});
