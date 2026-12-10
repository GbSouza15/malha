import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseGraph, type AgentNode } from "@malha/graph-schema";
import type { AgentRunRequest } from "@malha/engine/types";
import { z } from "zod";
import { AgentSdkRunner, buildSdkEnv, buildSdkOptions, explainApiError, paramsShape, readRepoInstructions } from "./index.js";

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

const req = (extra: Record<string, unknown> = {}, over: Partial<AgentRunRequest> = {}): AgentRunRequest => ({
  node: agentNode(extra),
  prompt: "faça",
  cwd: "/proj",
  ...over,
});

describe("buildSdkEnv", () => {
  const base = {
    PATH: "/usr/bin",
    HOME: "/home/x",
    ANTHROPIC_API_KEY: "chave-do-ambiente",
    ANTHROPIC_BASE_URL: "http://proxy-alheio",
    ANTHROPIC_AUTH_TOKEN: "token",
    CLAUDECODE: "1",
    CLAUDE_CODE_OAUTH_SCOPES: "x",
    CLAUDE_CONFIG_DIR: "/home/x/.claude",
    claude_agent_sdk_version: "0.3",
  };

  it("descarta tudo de ANTHROPIC_/CLAUDE* (que poderia redirecionar a autenticação) e mantém o neutro", () => {
    const env = buildSdkEnv(base, "sk-ant-do-cliente", "/dados/claude");
    expect(env["PATH"]).toBe("/usr/bin");
    expect(env["HOME"]).toBe("/home/x");
    expect(env["ANTHROPIC_BASE_URL"]).toBeUndefined();
    expect(env["ANTHROPIC_AUTH_TOKEN"]).toBeUndefined();
    expect(env["CLAUDECODE"]).toBeUndefined();
    expect(env["CLAUDE_CODE_OAUTH_SCOPES"]).toBeUndefined();
    expect(env["claude_agent_sdk_version"]).toBeUndefined(); // comparação sem diferenciar maiúsculas
  });

  it("usa a chave do cliente (não a do ambiente) e uma pasta de configuração própria, não a do usuário", () => {
    const env = buildSdkEnv(base, "sk-ant-do-cliente", "/dados/claude");
    expect(env["ANTHROPIC_API_KEY"]).toBe("sk-ant-do-cliente");
    expect(env["CLAUDE_CONFIG_DIR"]).toBe("/dados/claude");
  });

  it("compacta a conversa perto de 150 mil tokens, como no CLI", () => {
    expect(buildSdkEnv(base, "k", "/c")["CLAUDE_CODE_AUTO_COMPACT_WINDOW"]).toBe("150k");
  });

  it("ignora variáveis sem valor", () => {
    expect(buildSdkEnv({ A: undefined, PATH: "p" }, "k", "/c")).not.toHaveProperty("A");
  });
});

describe("buildSdkOptions", () => {
  const o = { env: {}, abortController: new AbortController() };

  it("esforço vai na opção effort; sem ele, a opção nem aparece", () => {
    expect(buildSdkOptions(req({ effort: "max" }), o).effort).toBe("max");
    expect("effort" in buildSdkOptions(req(), o)).toBe(false);
  });

  it("sem ferramentas declaradas o agente não tem nenhuma (nunca 'todas')", () => {
    expect(buildSdkOptions(req(), o).tools).toEqual([]);
  });

  it("no modo perguntar: as ferramentas de trabalho de um dev, e não o conjunto inteiro (sem subagentes)", () => {
    const opts = buildSdkOptions(req({ permissionMode: "manual", allowedTools: ["Read", "MultiEdit"] }, { askPermission: async () => true }), o);
    expect(opts.tools).toEqual(expect.arrayContaining(["Read", "Write", "Edit", "Bash", "Grep", "Glob", "WebFetch", "MultiEdit"]));
    expect(opts.tools).not.toContain("Agent");
    expect(opts.tools).not.toContain("Monitor");
    expect(Array.isArray(opts.tools)).toBe(true);
  });

  it("separa nomes de ferramentas (tools) dos padrões de aprovação (allowedTools)", () => {
    const opts = buildSdkOptions(req({ allowedTools: ["Read", "Bash(node *)", "Bash(git log *)", "Edit"] }), o);
    expect(opts.tools).toEqual(["Read", "Bash", "Edit"]);
    expect(opts.allowedTools).toEqual(["Read", "Bash(node *)", "Bash(git log *)", "Edit"]);
  });

  it("skills ligadas viram plugins locais (sem MCP deles) e liberam a ferramenta Skill", () => {
    const opts = buildSdkOptions(req({ allowedTools: ["Read"] }, { plugins: ["C:/s/a"] }), o);
    expect(opts.plugins).toEqual([{ type: "local", path: "C:/s/a", skipMcpDiscovery: true }]);
    expect(opts.skills).toEqual(["malha-a:a"]);
    expect(opts.tools).toEqual(["Read", "Skill"]);
    expect(opts.allowedTools).toContain("Skill");
    expect(opts.settingSources).toEqual([]);
    expect("plugins" in buildSdkOptions(req(), o)).toBe(false);
  });

  it("mapeia o modo de permissão (manual vira 'default': sem quem responda, o não liberado é negado)", () => {
    const mode = (permissionMode: string) => buildSdkOptions(req({ permissionMode }), o).permissionMode;
    expect(mode("plan")).toBe("plan");
    expect(mode("acceptEdits")).toBe("acceptEdits");
    expect(mode("dontAsk")).toBe("dontAsk");
    expect(mode("manual")).toBe("default");
  });

  it("isola a execução: nenhuma configuração (nem pessoal, nem do repositório), sem gravar sessão, sem bypass de permissões", () => {
    const opts = buildSdkOptions(req(), o);
    // Hooks de um .claude/settings.json do repositório rodariam comandos sem perguntar
    expect(opts.settingSources).toEqual([]);
    expect(opts.persistSession).toBe(false);
    expect(opts.permissionMode).not.toBe("bypassPermissions");
    expect(opts.allowDangerouslySkipPermissions).toBeUndefined();
    expect(opts.cwd).toBe("/proj");
  });

  it("com ferramentas, papel e instruções vão como acréscimo ao prompt padrão, sem as partes desta máquina", () => {
    expect(buildSdkOptions(req({ allowedTools: ["Read"] }), o).systemPrompt).toEqual({
      type: "preset",
      preset: "claude_code",
      append: "Seu papel: dev.\nImplemente.",
      excludeDynamicSections: true,
    });
  });

  it("sem ferramenta nenhuma, só o prompt mínimo (o do Claude Code sobra)", () => {
    expect(buildSdkOptions(req(), o).systemPrompt).toBe("Seu papel: dev.\nImplemente.");
    // Perguntar à pessoa precisa das ferramentas do Claude Code, então o prompt completo fica
    expect(buildSdkOptions(req({ permissionMode: "manual" }, { askPermission: async () => true }), o).systemPrompt).toMatchObject({ type: "preset" });
  });

  it("modelo do nó vence o padrão; sem nenhum, não envia", () => {
    expect(buildSdkOptions(req({ model: "opus" }), { ...o, defaultModel: "sonnet" }).model).toBe("opus");
    expect(buildSdkOptions(req(), { ...o, defaultModel: "sonnet" }).model).toBe("sonnet");
    expect(buildSdkOptions(req(), o)).not.toHaveProperty("model");
  });

  it("repassa saída estruturada, limite de turnos e orçamento restante", () => {
    const schema = { type: "object", properties: { ok: { type: "boolean" } } };
    const opts = buildSdkOptions(req({ outputSchema: schema, maxTurns: 7 }, { budgetRemainingUsd: 0.5 }), o);
    expect(opts.outputFormat).toEqual({ type: "json_schema", schema });
    expect(opts.maxTurns).toBe(7);
    expect(opts.maxBudgetUsd).toBe(0.5);
    expect(buildSdkOptions(req({}, { budgetRemainingUsd: 0 }), o)).not.toHaveProperty("maxBudgetUsd");
  });
});

describe("explainApiError", () => {
  it("explica em português o que fazer", () => {
    expect(explainApiError("authentication_failed")).toMatch(/recusou a API key/);
    // Na assinatura não há chave: é o login do Claude Code
    expect(explainApiError("authentication_failed", undefined, { localLogin: true })).toMatch(/login do Claude Code expirou/);
    expect(explainApiError("billing_error")).toMatch(/cobrança/);
    expect(explainApiError("rate_limit")).toMatch(/Limite de uso/);
    // Compactação que não para: a explicação certa, não "parâmetros inválidos"
    expect(explainApiError("invalid_request", "Autocompact is thrashing: the context refilled")).toMatch(/enchia de novo/);
    expect(explainApiError("coisa_nova")).toContain("coisa_nova");
  });
});

// ── run() com um `query` falso ──────────────────────────────────────────

type Msg = Record<string, unknown>;
const init = (apiKeySource = "ANTHROPIC_API_KEY"): Msg => ({ type: "system", subtype: "init", apiKeySource, model: "m" });
const assistant = (content: unknown[], error?: string): Msg => ({ type: "assistant", message: { content }, ...(error ? { error } : {}) });
const success = (extra: Msg = {}): Msg => ({ type: "result", subtype: "success", is_error: false, result: "feito", total_cost_usd: 0.0123, num_turns: 3, ...extra });

function fakeQuery(messages: Msg[], opts: { throwAfter?: Error } = {}) {
  const close = vi.fn();
  const calls: Array<{ prompt: string; options: Record<string, unknown> }> = [];
  const queryFn = ((params: { prompt: string; options: Record<string, unknown> }) => {
    calls.push(params);
    async function* gen() {
      for (const m of messages) yield m;
      if (opts.throwAfter) throw opts.throwAfter;
    }
    const g = gen() as AsyncGenerator<Msg, void> & { close: () => void };
    g.close = close;
    return g;
  }) as never;
  return { queryFn, close, calls };
}

/** `key = null` simula "nenhuma chave configurada" (undefined acionaria o valor padrão do parâmetro). */
const runner = (queryFn: never, key: string | null = "sk-ant-cliente") =>
  new AgentSdkRunner({ apiKey: () => key ?? undefined, configDir: "/cfg", queryFn, baseEnv: { PATH: "/p" } });

describe("AgentSdkRunner.run", () => {
  it("devolve texto, custo e turnos, e repassa os passos do agente em ordem", async () => {
    const { queryFn, calls, close } = fakeQuery([
      init(),
      assistant([{ type: "tool_use", name: "Write", input: { file_path: "a.txt" } }]),
      assistant([{ type: "text", text: "pronto" }]),
      success(),
    ]);
    const steps: string[] = [];
    const res = await runner(queryFn).run(req({}, { onProgress: (p) => steps.push(`${p.kind}:${p.text}`) }));

    expect(res).toEqual({ output: { text: "feito" }, text: "feito", costUsd: 0.0123, turns: 3 });
    expect(steps).toEqual(["tool:Write a.txt", "text:pronto"]);
    expect(calls[0]!.prompt).toBe("faça");
    expect(close).toHaveBeenCalled();
  });

  it("entrega a chave do cliente só no ambiente do subprocesso, nunca no prompt", async () => {
    const { queryFn, calls } = fakeQuery([init(), success()]);
    await runner(queryFn, "sk-ant-segredo").run(req());
    const env = calls[0]!.options["env"] as Record<string, string>;
    expect(env["ANTHROPIC_API_KEY"]).toBe("sk-ant-segredo");
    expect(JSON.stringify(calls[0]!.prompt)).not.toContain("sk-ant-segredo");
    expect(JSON.stringify({ ...calls[0]!.options, env: undefined })).not.toContain("sk-ant-segredo");
  });

  it("devolve a saída estruturada quando o nó tem schema, e falha se ela não vier", async () => {
    const schema = { type: "object", properties: { approved: { type: "boolean" } } };
    const ok = fakeQuery([init(), success({ structured_output: { approved: true } })]);
    expect((await runner(ok.queryFn).run(req({ outputSchema: schema }))).output).toEqual({ approved: true });

    const missing = fakeQuery([init(), success()]);
    await expect(runner(missing.queryFn).run(req({ outputSchema: schema }))).rejects.toThrow(/structured_output/);
  });

  it("sem API key configurada, nem tenta executar", async () => {
    const { queryFn, calls } = fakeQuery([init(), success()]);
    await expect(runner(queryFn, null).run(req())).rejects.toThrow(/Nenhuma API key/);
    await expect(runner(queryFn, "   ").run(req())).rejects.toThrow(/Nenhuma API key/);
    expect(calls).toHaveLength(0);
  });

  it("BYOK estrito: se a autenticação não vem da chave informada, aborta (não usa o login de ninguém)", async () => {
    for (const source of ["none", "oauth", "/login managed key", "apiKeyHelper"]) {
      const { queryFn, close } = fakeQuery([init(source), success()]);
      await expect(runner(queryFn).run(req())).rejects.toThrow(new RegExp(`fonte detectada foi "${source.replace(/[/]/g, "\\/")}"`));
      expect(close).toHaveBeenCalled();
    }
  });

  it("chave recusada: mensagem clara em português, não o texto cru do SDK", async () => {
    const { queryFn } = fakeQuery([
      init(),
      assistant([{ type: "text", text: "Invalid API key · Fix external API key" }], "authentication_failed"),
      success({ is_error: true, result: "Invalid API key · Fix external API key", total_cost_usd: 0 }),
    ]);
    await expect(runner(queryFn).run(req())).rejects.toThrow(/Anthropic recusou a API key/);
  });

  it("erro de API que o SDK lança em vez de devolver também é explicado", async () => {
    const { queryFn } = fakeQuery([init(), assistant([{ type: "text", text: "x" }], "billing_error")], { throwAfter: new Error("Claude Code returned an error result: x") });
    await expect(runner(queryFn).run(req())).rejects.toThrow(/cobrança/);
  });

  it("limite de turnos ou de orçamento aparece com o motivo", async () => {
    const { queryFn } = fakeQuery([init(), { type: "result", subtype: "error_max_turns", is_error: true, errors: ["passou de 3 turnos"], total_cost_usd: 0.4, num_turns: 3 }]);
    await expect(runner(queryFn).run(req())).rejects.toThrow(/error_max_turns: passou de 3 turnos/);
  });

  it("cancelar: encerra a execução, fecha o SDK e responde como cancelada", async () => {
    const ac = new AbortController();
    const close = vi.fn();
    const queryFn = (() => {
      async function* gen() {
        yield init();
        await new Promise((_, reject) => ac.signal.addEventListener("abort", () => reject(new Error("The operation was aborted")), { once: true }));
      }
      const g = gen() as AsyncGenerator<Msg, void> & { close: () => void };
      g.close = close;
      return g;
    }) as never;
    const p = runner(queryFn).run(req({}, { signal: ac.signal }));
    await new Promise((r) => setTimeout(r, 10));
    ac.abort();
    await expect(p).rejects.toThrow("execução cancelada");
    expect(close).toHaveBeenCalled();
  });

  it("sem resultado final, falha com uma mensagem útil", async () => {
    const { queryFn } = fakeQuery([init()]);
    await expect(runner(queryFn).run(req())).rejects.toThrow(/sem devolver um resultado/);
  });
});

describe("chamadas e memória", () => {
  const o = { env: {}, abortController: new AbortController() };
  const tools = [{ name: "chamar_rev", description: "Chama o Revisor", run: async (p: string) => `revisado: ${p}` }];

  it("as ferramentas de chamada viram um servidor MCP no processo, liberadas sem perguntar", async () => {
    const opts = buildSdkOptions(req({ allowedTools: ["Read"], permissionMode: "manual" }, { tools, askPermission: async () => false }), o);
    expect(opts.allowedTools).toEqual(["Read", "mcp__malha__chamar_rev"]);
    expect(Object.keys(opts.mcpServers ?? {})).toEqual(["malha"]);
    // Mesmo no modo "me perguntar", chamar a equipe não pergunta.
    const allow = await opts.canUseTool!("mcp__malha__chamar_rev", { pedido: "x" }, { signal: new AbortController().signal } as never);
    expect(allow).toMatchObject({ behavior: "allow" });
    const deny = await opts.canUseTool!("Bash", { command: "rm -rf /" }, { signal: new AbortController().signal } as never);
    expect(deny).toMatchObject({ behavior: "deny" });
  });

  it("sem ferramentas, nada de servidor MCP; sessão só quando pedida", () => {
    const plain = buildSdkOptions(req(), o);
    expect(plain).not.toHaveProperty("mcpServers");
    expect(plain.persistSession).toBe(false);
    const mem = buildSdkOptions(req({}, { session: { resume: "s-9" } }), o);
    expect(mem.persistSession).toBe(true);
    expect(mem.resume).toBe("s-9");
  });
});

describe("isolamento das ferramentas", () => {
  it("só os servidores MCP do Malha; com o login pessoal, sem os conectores da conta", async () => {
    const { buildLocalLoginEnv } = await import("./index.js");
    expect(buildSdkOptions(req(), { env: {}, abortController: new AbortController() }).strictMcpConfig).toBe(true);
    expect(buildLocalLoginEnv({ PATH: "p", CLAUDECODE: "1" })).toMatchObject({ PATH: "p", ENABLE_CLAUDEAI_MCP_SERVERS: "false" });
    expect(buildLocalLoginEnv({ CLAUDECODE: "1" })).not.toHaveProperty("CLAUDECODE");
  });
});

describe("limites do plano", () => {
  it("lê as janelas de 5 horas, semanal e por modelo; ignora o que não veio", async () => {
    const { toClaudePlanUsage } = await import("./index.js");
    expect(
      toClaudePlanUsage({
        subscription_type: "max",
        rate_limits_available: true,
        rate_limits: {
          five_hour: { utilization: 6, resets_at: "2026-11-06T19:49:59+00:00" },
          seven_day: { utilization: 3, resets_at: "2026-11-11T00:59:59+00:00" },
          seven_day_opus: null,
          seven_day_sonnet: { utilization: 1, resets_at: null },
          campo_novo: { utilization: 50 },
        },
      }),
    ).toEqual({
      plan: "max",
      available: true,
      windows: [
        { minutes: 300, usedPercent: 6, resetsAt: "2026-11-06T19:49:59+00:00" },
        { minutes: 10080, usedPercent: 3, resetsAt: "2026-11-11T00:59:59+00:00" },
        { minutes: 10080, model: "Sonnet", usedPercent: 1, resetsAt: null },
      ],
    });
    expect(toClaudePlanUsage({ subscription_type: null, rate_limits_available: false, rate_limits: null })).toEqual({ plan: null, available: false, windows: [] });
  });
});

describe("anexos no Agent SDK", () => {
  it("libera ler e dá acesso às pastas dos anexos", () => {
    const opts = buildSdkOptions({ ...req(), attachments: [
      { path: "C:/anexos/a/tela.png", name: "tela.png", kind: "image" as const },
      { path: "C:/anexos/b/dados.csv", name: "dados.csv", kind: "file" as const },
    ] }, { env: {}, abortController: new AbortController() });
    expect(opts.tools).toEqual(["Read"]);
    expect(opts.additionalDirectories).toHaveLength(2);
  });
});

describe("ferramentas externas (MCP) no Agent SDK", () => {
  const o = { env: {}, abortController: new AbortController() };
  it("os servidores entram e as ferramentas deles ficam liberadas", () => {
    const opts = buildSdkOptions(req({ allowedTools: ["Read"] }, { mcpServers: [{ name: "banco", transport: "stdio", command: "node", args: ["s.js"], env: { K: "v" } }] }), o);
    expect(opts.mcpServers).toMatchObject({ banco: { type: "stdio", command: "node", args: ["s.js"], env: { K: "v" } } });
    expect(opts.allowedTools).toContain("mcp__banco");
  });
});

describe("instruções do repositório (CLAUDE.md) no Agent SDK", () => {
  it("lê CLAUDE.md e .claude/CLAUDE.md da pasta da etapa, com teto; sem arquivo, nada", () => {
    const d = mkdtempSync(join(tmpdir(), "malha-sdk-claudemd-"));
    try {
      expect(readRepoInstructions(d)).toBe("");
      writeFileSync(join(d, "CLAUDE.md"), "Use pnpm.");
      mkdirSync(join(d, ".claude"));
      writeFileSync(join(d, ".claude", "CLAUDE.md"), "Testes com vitest.");
      expect(readRepoInstructions(d)).toBe("Use pnpm.\n\nTestes com vitest.");
      writeFileSync(join(d, "CLAUDE.md"), "x".repeat(50_000));
      expect(readRepoInstructions(d).length).toBeLessThan(40_100);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("o conteúdo chega ao prompt de sistema (com e sem ferramentas), sem ligar nenhuma fonte de configuração", async () => {
    const d = mkdtempSync(join(tmpdir(), "malha-sdk-claudemd-"));
    try {
      writeFileSync(join(d, "CLAUDE.md"), "Regra do repo: nunca use any.");
      const { queryFn, calls } = fakeQuery([init(), success()]);
      await runner(queryFn).run(req({ allowedTools: ["Read"] }, { cwd: d }));
      const opts = calls[0]!.options as { systemPrompt: { append: string }; settingSources: unknown };
      expect(opts.settingSources).toEqual([]);
      expect(opts.systemPrompt.append).toBe("Seu papel: dev.\nImplemente.\n\nInstruções do repositório (CLAUDE.md):\nRegra do repo: nunca use any.");
      const textOnly = fakeQuery([init(), success()]);
      await runner(textOnly.queryFn).run(req({}, { cwd: d }));
      expect(textOnly.calls[0]!.options["systemPrompt"]).toContain("nunca use any");
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});

// ── Mensagens da pessoa no meio do trabalho (modo streaming) ───────────────

describe("AgentSdkRunner.run com mensagens no meio do trabalho", () => {
  type UserMsg = { type: "user"; message: { content: string }; uuid: string };

  /** Uma caixa de mensagens como a do engine. */
  function box() {
    const notes: string[] = [];
    const listeners = new Set<() => void>();
    return {
      push(text: string) {
        notes.push(text);
        for (const l of listeners) l();
      },
      followUps: {
        take: () => notes.splice(0),
        onArrive: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
      },
    };
  }

  it("a mensagem entra na mesma sessão e o trabalho só termina quando ela foi respondida", async () => {
    const b = box();
    const received: string[] = [];
    const close = vi.fn();
    const queryFn = ((params: { prompt: AsyncIterable<UserMsg> }) => {
      async function* gen() {
        const input = params.prompt[Symbol.asyncIterator]();
        const first = (await input.next()).value as UserMsg;
        received.push(first.message.content);
        yield init();
        yield assistant([{ type: "text", text: "lendo o projeto" }]);
        // A pessoa escreve enquanto ele trabalha
        b.push("use pnpm, não npm");
        const second = (await input.next()).value as UserMsg;
        received.push(second.message.content);
        yield assistant([{ type: "text", text: "trocando para pnpm" }]);
        yield success({ result: "feito com pnpm", total_cost_usd: 0.05, user_message_uuids: [first.uuid, second.uuid] });
        // Nada mais a responder: o runner não deve pedir mais nada
        yield assistant([{ type: "text", text: "isto não pode aparecer" }]);
      }
      const g = gen() as AsyncGenerator<Msg, void> & { close: () => void };
      g.close = close;
      return g;
    }) as never;
    const steps: string[] = [];
    const res = await runner(queryFn).run(req({}, { followUps: b.followUps, onProgress: (p) => steps.push(p.text) }));
    expect(received[0]).toBe("faça");
    expect(received[1]).toContain("- use pnpm, não npm");
    expect(res.text).toBe("feito com pnpm");
    expect(res.costUsd).toBe(0.05);
    expect(steps).toEqual(["lendo o projeto", "trocando para pnpm"]);
    expect(close).toHaveBeenCalled();
  });

  it("mensagem ainda não respondida no primeiro resultado: espera o turno seguinte", async () => {
    const b = box();
    const queryFn = ((params: { prompt: AsyncIterable<UserMsg> }) => {
      async function* gen() {
        const input = params.prompt[Symbol.asyncIterator]();
        const first = (await input.next()).value as UserMsg;
        yield init();
        b.push("e os testes?");
        const second = (await input.next()).value as UserMsg;
        // O primeiro turno termina sem ter encaixado a mensagem: ela vira o turno seguinte
        yield success({ result: "primeiro", user_message_uuids: [first.uuid], queued_turn_count: 1 });
        yield success({ result: "testes ok", user_message_uuids: [second.uuid], total_cost_usd: 0.09 });
      }
      const g = gen() as AsyncGenerator<Msg, void> & { close: () => void };
      g.close = vi.fn();
      return g;
    }) as never;
    const res = await runner(queryFn).run(req({}, { followUps: b.followUps }));
    expect(res.text).toBe("testes ok");
    expect(res.costUsd).toBe(0.09);
  });

  it("sem mensagens novas, termina no primeiro resultado (como sempre)", async () => {
    const b = box();
    const queryFn = ((params: { prompt: AsyncIterable<UserMsg> }) => {
      async function* gen() {
        await params.prompt[Symbol.asyncIterator]().next();
        yield init();
        yield success();
      }
      const g = gen() as AsyncGenerator<Msg, void> & { close: () => void };
      g.close = vi.fn();
      return g;
    }) as never;
    const res = await runner(queryFn).run(req({}, { followUps: b.followUps }));
    expect(res.text).toBe("feito");
  });
});

describe("paramsShape", () => {
  it("vira o esquema que o SDK pede, com os opcionais marcados", () => {
    const shape = paramsShape([
      { name: "texto", description: "o post", type: "string", required: true },
      { name: "fixar", description: "fixar no topo", type: "boolean", required: false },
      { name: "vezes", description: "quantas", type: "number", required: true },
    ]);
    const schema = z.object(shape);
    expect(schema.safeParse({ texto: "oi", vezes: 2 }).success).toBe(true);
    expect(schema.safeParse({ texto: "oi" }).success).toBe(false);
    expect(schema.safeParse({ texto: 1, vezes: 2 }).success).toBe(false);
    expect(schema.safeParse({ texto: "oi", vezes: 2, fixar: "sim" }).success).toBe(false);
  });
});

describe("outro provedor", () => {
  it("monta o ambiente com o token, a chave da Anthropic vazia e todos os modelos no do provedor", async () => {
    const { buildGatewayEnv, gatewayModel } = await import("./index.js");
    const env = buildGatewayEnv({ PATH: "/bin", ANTHROPIC_API_KEY: "sk-ant-da-maquina", CLAUDE_CODE_OAUTH_TOKEN: "x" }, "tok", "/cfg", "https://openrouter.ai/api", "openai/gpt-5");
    expect(env["ANTHROPIC_API_KEY"]).toBe("");
    expect(env["ANTHROPIC_AUTH_TOKEN"]).toBe("tok");
    expect(env["ANTHROPIC_BASE_URL"]).toBe("https://openrouter.ai/api");
    expect(env["ANTHROPIC_DEFAULT_HAIKU_MODEL"]).toBe("openai/gpt-5");
    expect(env["CLAUDE_CODE_SUBAGENT_MODEL"]).toBe("openai/gpt-5");
    expect(env["CLAUDE_CODE_OAUTH_TOKEN"]).toBeUndefined();
    expect(env["CLAUDE_CONFIG_DIR"]).toBe("/cfg");
    expect(gatewayModel("sonnet", "m")).toBe("m");
    expect(gatewayModel("claude-opus-5-5", "m")).toBe("m");
    expect(gatewayModel(undefined, "m")).toBe("m");
    expect(gatewayModel("deepseek-v4-flash", "m")).toBe("deepseek-v4-flash");
  });
});
