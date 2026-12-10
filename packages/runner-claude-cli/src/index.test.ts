import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseGraph, type AgentNode } from "@malha/graph-schema";
import {
  AUTO_TOOLS,
  buildClaudeArgs,
  builtInToolNames,
  claudeMcpConfig,
  parseClaudeResult,
  parseStreamLine,
  prepareClaudeArgs,
  readRepoInstructions,
  summarizeToolInput,
} from "./index.js";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "malha-cli-test-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function agentNode(extra: Record<string, unknown> = {}): AgentNode {
  const g = parseGraph({
    version: 1,
    id: "g",
    name: "g",
    entry: "a",
    nodes: [{ id: "a", type: "agent", role: "dev", systemPrompt: "Implemente.", ...extra }],
  });
  return g.nodes[0] as AgentNode;
}

describe("buildClaudeArgs", () => {
  it("economia: só as ferramentas da etapa, sem as configurações pessoais e com o prompt de sistema estável", () => {
    const args = buildClaudeArgs({ node: agentNode({ allowedTools: ["Read", "Bash(npm test *)", "Bash(git log *)"] }), prompt: "x", cwd: "." });
    // Os nomes vão em --tools (o que o modelo vê); os padrões, em --allowed-tools (o que roda sem perguntar)
    expect(args.slice(args.indexOf("--tools") + 1, args.indexOf("--tools") + 3)).toEqual(["Read", "Bash"]);
    expect(args.slice(args.indexOf("--allowed-tools") + 1, args.indexOf("--allowed-tools") + 4)).toEqual(["Read", "Bash(npm test *)", "Bash(git log *)"]);
    // Nenhuma configuração do repositório nem da máquina (hooks de um .claude/settings.json rodariam comandos)
    expect(args[args.indexOf("--setting-sources") + 1]).toBe("");
    expect(args).toContain("--exclude-dynamic-system-prompt-sections");
    expect(args).toContain("--append-system-prompt");
  });

  it("skills ligadas: uma --plugin-dir por skill e a ferramenta Skill liberada", () => {
    const args = buildClaudeArgs({ node: agentNode({ allowedTools: ["Read"] }), prompt: "x", cwd: ".", plugins: ["C:/a", "C:/b"] });
    expect(args.filter((_, i) => args[i - 1] === "--plugin-dir")).toEqual(["C:/a", "C:/b"]);
    expect(args.slice(args.indexOf("--tools") + 1, args.indexOf("--tools") + 3)).toEqual(["Read", "Skill"]);
    // Sem skills, nada de Skill nem de --plugin-dir (a configuração da máquina continua de fora)
    const none = buildClaudeArgs({ node: agentNode({ allowedTools: ["Read"] }), prompt: "x", cwd: "." });
    expect(none).not.toContain("--plugin-dir");
    expect(none).not.toContain("Skill");
    const auto = buildClaudeArgs({ node: agentNode({ permissionMode: "auto" }), prompt: "x", cwd: ".", plugins: ["C:/a"] });
    expect(auto.slice(auto.indexOf("--allowed-tools"))).toContain("Skill");
  });

  it("etapa sem ferramenta nenhuma: prompt mínimo no lugar do prompt do Claude Code", () => {
    const args = buildClaudeArgs({ node: agentNode(), prompt: "x", cwd: "." });
    expect(args[args.indexOf("--system-prompt") + 1]).toBe("Seu papel: dev.\nImplemente.");
    expect(args).not.toContain("--append-system-prompt");
    expect(args).not.toContain("--exclude-dynamic-system-prompt-sections");
    // Com uma ferramenta externa, o prompt completo continua
    const mcp = buildClaudeArgs({ node: agentNode(), prompt: "x", cwd: ".", mcpServers: [{ name: "docs", transport: "http", url: "https://x", headers: {} }] }, undefined, "mcp.json");
    expect(mcp).toContain("--append-system-prompt");
  });

  it("nomes das ferramentas embutidas, sem as externas e sem repetir", () => {
    expect(builtInToolNames(["Bash(npm *)", "Bash(git *)", "Read", "mcp__docs"])).toEqual(["Bash", "Read"]);
  });

  it("esforço vai em --effort; sem ele, nada (o padrão do modelo)", () => {
    const args = buildClaudeArgs({ node: agentNode({ effort: "high" }), prompt: "x", cwd: "." });
    expect(args[args.indexOf("--effort") + 1]).toBe("high");
    expect(buildClaudeArgs({ node: agentNode(), prompt: "x", cwd: "." })).not.toContain("--effort");
  });

  it("sem ferramentas declaradas, desliga todas (nunca libera tudo)", () => {
    const args = buildClaudeArgs({ node: agentNode(), prompt: "x", cwd: "." });
    const i = args.indexOf("--tools");
    expect(i).toBeGreaterThan(-1);
    expect(args[i + 1]).toBe("");
    expect(args).not.toContain("--allowed-tools");
  });

  it("passa ferramentas, modo de permissão, modelo e schema", () => {
    const schema = { type: "object", properties: { approved: { type: "boolean" } } };
    const args = buildClaudeArgs(
      {
        node: agentNode({
          allowedTools: ["Read", "Bash(node *)"],
          permissionMode: "dontAsk",
          model: "opus",
          outputSchema: schema,
        }),
        prompt: "x",
        cwd: ".",
      },
      "sonnet",
    );
    expect(args.slice(args.indexOf("--allowed-tools") + 1, args.indexOf("--allowed-tools") + 3)).toEqual([
      "Read",
      "Bash(node *)",
    ]);
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("dontAsk");
    expect(args[args.indexOf("--model") + 1]).toBe("opus"); // nó vence o padrão
    expect(JSON.parse(args[args.indexOf("--json-schema") + 1]!)).toEqual(schema);
  });

  it("usa o modelo padrão e aplica o orçamento restante", () => {
    const args = buildClaudeArgs({ node: agentNode(), prompt: "x", cwd: ".", budgetRemainingUsd: 0.5 }, "sonnet");
    expect(args[args.indexOf("--model") + 1]).toBe("sonnet");
    expect(args[args.indexOf("--max-budget-usd") + 1]).toBe("0.5000");
  });

  it("modo automático libera tudo sem pular a checagem de segurança; manual vira o padrão do CLI", () => {
    const auto = buildClaudeArgs({ node: agentNode({ permissionMode: "auto" }), prompt: "x", cwd: "." });
    expect(auto[auto.indexOf("--permission-mode") + 1]).toBe("acceptEdits");
    expect(auto).toContain("Bash");
    expect(auto).not.toContain("--dangerously-skip-permissions");
    // Só as ferramentas do modo automático são enviadas ao modelo (não todas as do Claude Code)
    expect(auto.slice(auto.indexOf("--tools") + 1, auto.indexOf("--allowed-tools"))).toEqual(AUTO_TOOLS);
    const manual = buildClaudeArgs({ node: agentNode({ permissionMode: "manual" }), prompt: "x", cwd: "." });
    expect(manual[manual.indexOf("--permission-mode") + 1]).toBe("default");
  });

  it("aplica o máximo de turnos do nó só quando definido", () => {
    expect(buildClaudeArgs({ node: agentNode(), prompt: "x", cwd: "." })).not.toContain("--max-turns");
    const args = buildClaudeArgs({ node: agentNode({ maxTurns: 12 }), prompt: "x", cwd: "." });
    expect(args[args.indexOf("--max-turns") + 1]).toBe("12");
  });

  it("não envia o prompt como argumento (vai por stdin)", () => {
    const args = buildClaudeArgs({ node: agentNode(), prompt: "SEGREDO-DO-PROMPT", cwd: "." });
    expect(args.join(" ")).not.toContain("SEGREDO-DO-PROMPT");
  });
});

describe("parseClaudeResult", () => {
  it("usa structured_output quando o nó tem schema", () => {
    const r = parseClaudeResult(
      { subtype: "success", result: '{"ok":true}', structured_output: { ok: true }, total_cost_usd: 0.02, num_turns: 2 },
      true,
    );
    expect(r).toMatchObject({ output: { ok: true }, costUsd: 0.02, turns: 2 });
  });

  it("guarda os tokens do resultado (modelUsage, que soma os subagentes)", () => {
    const r = parseClaudeResult(
      { subtype: "success", result: "ok", total_cost_usd: 0.01, usage: { input_tokens: 1 }, modelUsage: { "claude-haiku-5-5": { inputTokens: 5, outputTokens: 2, cacheReadInputTokens: 40, cacheCreationInputTokens: 3 } } },
      false,
    );
    expect(r.usage).toEqual({ input: 5, output: 2, cacheRead: 40, cacheWrite: 3, models: ["claude-haiku-5-5"] });
    expect(parseClaudeResult({ subtype: "success", result: "ok" }, false)).not.toHaveProperty("usage");
  });

  it("sem schema, a saída é { text }", () => {
    const r = parseClaudeResult({ subtype: "success", result: "feito", total_cost_usd: 0.1 }, false);
    expect(r.output).toEqual({ text: "feito" });
  });

  it("lança quando o nó exige schema e o claude não devolveu", () => {
    expect(() => parseClaudeResult({ subtype: "success", result: "texto livre" }, true)).toThrow(/structured_output/);
  });

  it("lança em is_error e em subtype diferente de success", () => {
    expect(() => parseClaudeResult({ is_error: true, result: "falhou" }, false)).toThrow(/falhou/);
    expect(() => parseClaudeResult({ subtype: "error_max_budget_usd" }, false)).toThrow(/error_max_budget_usd/);
    expect(() => parseClaudeResult({ subtype: "error_max_turns", num_turns: 3 }, false)).toThrow(/limite de 3 turnos/);
  });
});

describe("buildClaudeArgs: streaming", () => {
  it("pede stream-json com --verbose (exigido pelo claude nesse formato)", () => {
    const args = buildClaudeArgs({ node: agentNode(), prompt: "x", cwd: "." });
    expect(args[args.indexOf("--output-format") + 1]).toBe("stream-json");
    expect(args).toContain("--verbose");
    expect(args).not.toContain("--include-partial-messages");
  });
});

// Linhas no formato real capturado do `claude -p --output-format stream-json --verbose`.
const toolUse = JSON.stringify({
  type: "assistant",
  message: { content: [{ type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "C:/proj/a.txt" } }] },
});
const text = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "  O arquivo contém uma frase.  " }] } });

describe("parseStreamLine", () => {
  it("extrai o uso de ferramenta com o parâmetro que a descreve", () => {
    expect(parseStreamLine(toolUse).progress).toEqual([{ kind: "tool", text: "Read C:/proj/a.txt" }]);
  });

  it("extrai o texto do assistente, sem espaços nas pontas", () => {
    expect(parseStreamLine(text).progress).toEqual([{ kind: "text", text: "O arquivo contém uma frase." }]);
  });

  it("devolve vários passos de uma mesma mensagem, em ordem", () => {
    const line = JSON.stringify({
      type: "assistant",
      message: { content: [{ type: "text", text: "vou ler" }, { type: "tool_use", name: "Grep", input: { pattern: "foo" } }] },
    });
    expect(parseStreamLine(line).progress.map((p) => p.kind)).toEqual(["text", "tool"]);
  });

  it("a conversa compactada pelo Claude Code vira um passo, com o antes e o depois em tokens", () => {
    const line = JSON.stringify({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto", pre_tokens: 20441, post_tokens: 1551 } });
    expect(parseStreamLine(line).progress).toEqual([{ kind: "tool", text: "Compact 20441 1551" }]);
    // O aviso de "compactando" e outras mensagens de sistema não aparecem
    expect(parseStreamLine(JSON.stringify({ type: "system", subtype: "status", status: "compacting" })).progress).toEqual([]);
  });

  it("compactação que não para vira uma explicação em português", () => {
    const res = { type: "result", subtype: "success", is_error: true, result: "Autocompact is thrashing: the context refilled to the limit within 3 turns." };
    expect(() => parseClaudeResult(res, false)).toThrow(/enchia de novo logo depois de cada compactação/);
  });

  it("devolve a linha result para o parseClaudeResult", () => {
    const line = JSON.stringify({ type: "result", subtype: "success", result: "ok", total_cost_usd: 0.01, structured_output: { a: 1 } });
    const { result } = parseStreamLine(line);
    expect(parseClaudeResult(result!, true)).toMatchObject({ output: { a: 1 }, costUsd: 0.01 });
  });

  it("ignora o que não é passo do agente: resultado de ferramenta, system, lixo e texto vazio", () => {
    const user = JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", content: "x" }] } });
    const system = JSON.stringify({ type: "system", subtype: "init" });
    const blank = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "   " }] } });
    for (const l of [user, system, blank, "não é json", ""]) expect(parseStreamLine(l)).toEqual({ progress: [] });
  });

  it("corta textos enormes", () => {
    const big = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "x".repeat(10_000) }] } });
    expect(parseStreamLine(big).progress[0]!.text.length).toBeLessThan(4100);
  });
});

describe("summarizeToolInput", () => {
  it("prefere o campo mais informativo e cai no JSON quando não há", () => {
    expect(summarizeToolInput("Bash", { command: "node --test", description: "roda" })).toBe("Bash node --test");
    expect(summarizeToolInput("Grep", { pattern: "foo", path: "src" })).toBe("Grep foo");
    expect(summarizeToolInput("Custom", { x: 1 })).toBe('Custom {"x":1}');
    expect(summarizeToolInput("Nada", {})).toBe("Nada");
    expect(summarizeToolInput("Nulo", null)).toBe("Nulo");
  });
});

describe("memória (modo conversa)", () => {
  it("sem sessão não grava; com sessão grava e continua a anterior", () => {
    expect(buildClaudeArgs({ node: agentNode(), prompt: "x", cwd: "." })).toContain("--no-session-persistence");
    const first = buildClaudeArgs({ node: agentNode(), prompt: "x", cwd: ".", session: {} });
    expect(first).not.toContain("--no-session-persistence");
    expect(first).not.toContain("--resume");
    const next = buildClaudeArgs({ node: agentNode(), prompt: "x", cwd: ".", session: { resume: "abc-123" } });
    expect(next.slice(next.indexOf("--resume"), next.indexOf("--resume") + 2)).toEqual(["--resume", "abc-123"]);
  });

  it("devolve o id da sessão do resultado", () => {
    expect(parseClaudeResult({ type: "result", subtype: "success", result: "ok", session_id: "s-1" }, false).sessionId).toBe("s-1");
  });
});

describe("isolamento das ferramentas", () => {
  it("nenhum servidor MCP do usuário nem conector da conta claude.ai entra no agente", async () => {
    const { agentEnv } = await import("./index.js");
    expect(buildClaudeArgs({ node: agentNode(), prompt: "x", cwd: "." })).toContain("--strict-mcp-config");
    expect(agentEnv({ PATH: "p" })).toEqual({ PATH: "p", ENABLE_CLAUDEAI_MCP_SERVERS: "false", CLAUDE_CODE_AUTO_COMPACT_WINDOW: "150k" });
  });
});

describe("anexos", () => {
  it("libera ler e dá acesso às pastas dos anexos, mesmo sem ferramentas declaradas", () => {
    const args = buildClaudeArgs({ node: agentNode(), prompt: "x", cwd: ".", attachments: [
      { path: "C:/anexos/a/tela.png", name: "tela.png", kind: "image" as const },
      { path: "C:/anexos/b/dados.csv", name: "dados.csv", kind: "file" as const },
    ] });
    expect(args.slice(args.indexOf("--tools") + 1, args.indexOf("--tools") + 2)).toEqual(["Read"]);
    expect(args[args.indexOf("--allowed-tools") + 1]).toBe("Read");
    const dirs = args.flatMap((a, i) => (a === "--add-dir" ? [args[i + 1]] : []));
    expect(dirs).toHaveLength(2);
  });
});

describe("ferramentas externas (MCP)", () => {
  const servers = [
    { name: "banco", transport: "stdio" as const, command: "node", args: ["srv.js"], env: { TOKEN: "segredo" } },
    { name: "docs", transport: "http" as const, url: "https://mcp.exemplo.com/mcp", headers: { Authorization: "Bearer x" } },
  ];
  it("só com arquivo de configuração e as ferramentas delas liberadas", () => {
    const args = buildClaudeArgs({ node: agentNode({ allowedTools: ["Read"], permissionMode: "dontAsk" }), prompt: "x", cwd: ".", mcpServers: servers }, undefined, "/tmp/mcp.json");
    expect(args).toContain("--strict-mcp-config");
    expect(args[args.indexOf("--mcp-config") + 1]).toBe("/tmp/mcp.json");
    expect(args.join(" ")).toContain("--allowed-tools mcp__banco mcp__docs");
    // O segredo nunca vai na linha de comando
    expect(args.join(" ")).not.toContain("segredo");
  });
  it("no modo automático também liberadas; sem servidores, nada de --mcp-config", () => {
    expect(buildClaudeArgs({ node: agentNode({ permissionMode: "auto" }), prompt: "x", cwd: ".", mcpServers: servers }, undefined, "/f")).toContain("mcp__banco");
    expect(buildClaudeArgs({ node: agentNode(), prompt: "x", cwd: "." })).not.toContain("--mcp-config");
  });
  it("monta a configuração no formato do Claude Code", () => {
    expect(claudeMcpConfig(servers)).toEqual({
      mcpServers: {
        banco: { type: "stdio", command: "node", args: ["srv.js"], env: { TOKEN: "segredo" } },
        docs: { type: "http", url: "https://mcp.exemplo.com/mcp", headers: { Authorization: "Bearer x" } },
      },
    });
  });
});

describe("instruções do repositório (CLAUDE.md)", () => {
  it("lê CLAUDE.md e .claude/CLAUDE.md da pasta da etapa, com teto; sem arquivo, nada", () => {
    const d = tmp();
    expect(readRepoInstructions(d)).toBe("");
    writeFileSync(join(d, "CLAUDE.md"), "Use pnpm.\n");
    mkdirSync(join(d, ".claude"));
    writeFileSync(join(d, ".claude", "CLAUDE.md"), "Testes com vitest.");
    expect(readRepoInstructions(d)).toBe("Use pnpm.\n\nTestes com vitest.");
    writeFileSync(join(d, "CLAUDE.md"), "x".repeat(50_000));
    const capped = readRepoInstructions(d);
    expect(capped.startsWith("x".repeat(40_000))).toBe(true);
    expect(capped).toMatch(/cortado/);
    expect(capped.length).toBeLessThan(40_100);
  });

  it("um CLAUDE.md que é link para fora da pasta não é lido", () => {
    const fora = tmp();
    writeFileSync(join(fora, "segredo.md"), "SEGREDO");
    const d = tmp();
    try {
      symlinkSync(join(fora, "segredo.md"), join(d, "CLAUDE.md"), "file");
    } catch {
      return; // sem permissão para criar links (Windows sem modo desenvolvedor): nada a testar
    }
    expect(readRepoInstructions(d)).toBe("");
  });

  it("o conteúdo chega ao prompt de sistema por um arquivo temporário, que some no fim", () => {
    const d = tmp();
    writeFileSync(join(d, "CLAUDE.md"), "Regra do repo: nunca use any.");
    const { args, cleanup } = prepareClaudeArgs({ node: agentNode({ allowedTools: ["Read"] }), prompt: "x", cwd: d });
    const file = args[args.indexOf("--append-system-prompt-file") + 1]!;
    const text = readFileSync(file, "utf8");
    expect(text).toContain("Seu papel: dev.\nImplemente.");
    expect(text).toContain("Instruções do repositório (CLAUDE.md):\nRegra do repo: nunca use any.");
    expect(args).not.toContain("--append-system-prompt");
    expect(args).toContain("--exclude-dynamic-system-prompt-sections");
    expect(args[args.indexOf("--setting-sources") + 1]).toBe("");
    cleanup();
    expect(existsSync(file)).toBe(false);

    // Etapa sem ferramentas: o prompt mínimo também leva as instruções
    const textOnly = prepareClaudeArgs({ node: agentNode(), prompt: "x", cwd: d });
    expect(readFileSync(textOnly.args[textOnly.args.indexOf("--system-prompt-file") + 1]!, "utf8")).toContain("nunca use any");
    textOnly.cleanup();

    // Sem CLAUDE.md, o papel vai direto (sem arquivo temporário)
    const plain = prepareClaudeArgs({ node: agentNode(), prompt: "x", cwd: tmp() });
    expect(plain.args[plain.args.indexOf("--system-prompt") + 1]).toBe("Seu papel: dev.\nImplemente.");
  });
});
