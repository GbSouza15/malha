import { describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import { runGraph, type AgentRunRequest, type AgentRunResult, type RunEvent } from "@malha/engine";
import { agentGraphInput, chatMode, conversationTitle, memoryFor, outputText, planTurn, rememberingNodes, replyOf, resolveAgentRefs } from "./index.js";

const agent = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: "agent", role: id, systemPrompt: "x", label: id.toUpperCase(), ...extra });

const direct = parseGraph({
  version: 1,
  id: "d",
  name: "d",
  entry: "chat",
  nodes: [{ id: "chat", type: "chat", instructions: "responda em português" }, agent("dev"), agent("doc", { memory: false })],
  edges: [
    { id: "a", from: "chat", to: "dev" },
    { id: "b", from: "dev", to: "doc" },
  ],
});

const team = parseGraph({
  version: 1,
  id: "t",
  name: "t",
  entry: "chat",
  nodes: [{ id: "chat", type: "chat", maxCostPerMessageUsd: 0.5, maxCostUsd: 2, maxCallsPerMessage: 4 }, agent("dev"), agent("rev")],
  edges: [
    { id: "a", from: "chat", to: "dev", kind: "call" },
    { id: "b", from: "chat", to: "rev", kind: "call" },
  ],
});

describe("pedido", () => {
  it("modo direto leva as instruções do chat junto com a mensagem; equipe deixa para o coordenador", () => {
    expect(chatMode(direct)).toBe("direct");
    expect(chatMode(team)).toBe("team");
    const d = planTurn(direct, " crie um botão ", 0);
    expect(d).toMatchObject({ ok: true, task: "crie um botão\n\n(Instruções desta conversa: responda em português)" });
    expect(planTurn(team, "oi", 0)).toMatchObject({ ok: true, task: "oi" });
    expect(planTurn(direct, "   ", 0)).toMatchObject({ ok: false });
  });

  it("limites do chat: custo por mensagem, o que sobra do teto da conversa e chamadas", () => {
    const fresh = planTurn(team, "x", 0);
    expect(fresh.ok && fresh.graph.limits).toMatchObject({ maxBudgetUsd: 0.5, maxCalls: 4 });
    const almost = planTurn(team, "x", 1.8);
    expect(almost.ok && almost.graph.limits.maxBudgetUsd).toBeCloseTo(0.2);
    expect(planTurn(team, "x", 2)).toMatchObject({ ok: false, reason: expect.stringContaining("teto dela é US$ 2.00") });
    // Sem tetos configurados, nada trava.
    const open = planTurn(direct, "x", 999);
    expect(open.ok && open.graph.limits.maxBudgetUsd).toBeUndefined();
  });

  it("memória: agentes lembram (menos quem desligou) e o coordenador também; com a memória do chat desligada, ninguém", () => {
    expect([...rememberingNodes(direct)]).toEqual(["dev"]);
    expect([...rememberingNodes(team)].sort()).toEqual(["chat", "dev", "rev"]);
    const off = parseGraph({ ...direct, nodes: direct.nodes.map((n) => (n.type === "chat" ? { ...n, memory: false } : n)) });
    expect(rememberingNodes(off).size).toBe(0);

    const sessions: Record<string, string> = { dev: "s1" };
    const saved: string[] = [];
    const m = memoryFor(direct, sessions, (id, s) => saved.push(`${id}=${s}`));
    expect(m("doc")).toBeUndefined();
    const dev = m("dev")!;
    expect(dev.resume).toBe("s1");
    dev.save("s2");
    expect(sessions).toEqual({ dev: "s2" });
    expect(saved).toEqual(["dev=s2"]);
  });

  it("título vem da primeira linha", () => {
    expect(conversationTitle("  Adicione login\ncom Google ")).toBe("Adicione login");
    expect(conversationTitle("x".repeat(80))).toHaveLength(58);
  });
});

describe("resposta", () => {
  const collect = () => {
    const events: RunEvent[] = [];
    return { events, sink: { emit: (e: RunEvent) => void events.push(e) } };
  };

  it("modo direto: a resposta é o que a última etapa entregou; etapas com custo", async () => {
    const { events, sink } = collect();
    const runner = { run: async (r: AgentRunRequest): Promise<AgentRunResult> => ({ output: { text: `${r.node.id} terminou` }, text: "", costUsd: 0.01 }) };
    await runGraph({ graph: direct, task: "x", cwd: ".", runner, sink });
    const reply = replyOf(direct, events);
    expect(reply).toMatchObject({ text: "doc terminou", status: "completed", calls: 0 });
    expect(reply.steps.map((s) => s.label)).toEqual(["DEV", "DOC"]);
    expect(reply.costUsd).toBeCloseTo(0.02);
  });

  it("revisão com volta: o veredito e as voltas vêm antes do relatório", async () => {
    const review = parseGraph({
      version: 1, id: "r", name: "r", entry: "chat",
      nodes: [
        { id: "chat", type: "chat" },
        { id: "dev", type: "agent", role: "dev", systemPrompt: "" },
        { id: "rev", type: "agent", role: "rev", systemPrompt: "", review: { returnTo: "dev", maxRounds: 1 } },
      ],
      edges: [{ id: "a", from: "chat", to: "dev" }, { id: "b", from: "dev", to: "rev" }],
    });
    const run = async (approveOn: number) => {
      const { events, sink } = collect();
      let n = 0;
      const runner = {
        run: async (r: AgentRunRequest): Promise<AgentRunResult> =>
          r.node.id === "rev"
            ? { output: ++n >= approveOn ? { aprovado: true, relatorio: "Tudo certo.", correcoes: "" } : { aprovado: false, relatorio: "Faltou teste.", correcoes: "Escreva o teste." }, text: "", costUsd: 0 }
            : { output: { text: "feito" }, text: "", costUsd: 0 },
      };
      await runGraph({ graph: review, task: "x", cwd: ".", runner, sink });
      return replyOf(review, events).text;
    };
    expect(await run(1)).toBe("**✅ Revisão aprovada** · de primeira\n\nTudo certo.");
    expect(await run(2)).toBe("**✅ Revisão aprovada** · 1 volta para correção\n\nTudo certo.");
    const failed = await run(99);
    expect(failed.startsWith("**❌ Revisão reprovada** · depois de 1 volta para correção\n\nFaltou teste.\n\n## O que ainda falta corrigir\nEscreva o teste.")).toBe(true);
    expect(failed).toContain("Não consegui terminar: a revisão");
  });

  it("equipe: a resposta é a do coordenador; as etapas dizem quem chamou", async () => {
    const { events, sink } = collect();
    const runner = {
      run: async (r: AgentRunRequest): Promise<AgentRunResult> => {
        if (r.node.id === "chat") {
          await r.tools!.find((t) => t.name === "chamar_dev")!.run("faça");
          return { output: { text: "Feito pelo Dev." }, text: "", costUsd: 0.02 };
        }
        return { output: { text: "ok" }, text: "", costUsd: 0.01 };
      },
    };
    await runGraph({ graph: team, task: "x", cwd: ".", runner, sink });
    const reply = replyOf(team, events);
    expect(reply).toMatchObject({ text: "Feito pelo Dev.", status: "completed", calls: 1 });
    expect(reply.steps).toEqual([expect.objectContaining({ label: "DEV", calledBy: "chat", ok: true })]);
  });

  it("falha e cancelamento viram texto para a pessoa", async () => {
    const { events, sink } = collect();
    const runner = { run: async (): Promise<AgentRunResult> => Promise.reject(new Error("sem crédito")) };
    await runGraph({ graph: direct, task: "x", cwd: ".", runner, sink });
    expect(replyOf(direct, events)).toMatchObject({ status: "failed", text: expect.stringContaining("Não consegui terminar") });
    expect(replyOf(direct, events).text).toContain("sem crédito");
  });

  it("texto de cada tipo de saída", () => {
    expect(outputText({ text: "a" })).toBe("a");
    expect(outputText({ passou: true, resumo: "✓ Testes" })).toBe("✓ Testes");
    expect(outputText({ ok: true, exitCode: 0, stdout: "3 passando\n", stderr: "" })).toBe("O comando terminou sem erro.\n\n3 passando");
    expect(outputText({ aprovado: true, nota: 9 })).toBe("aprovado: true\nnota: 9");
  });
});

describe("agente como conversa", () => {
  const base = { id: "a1", name: "Revisor", purpose: "Revise código.", provider: "claude" as const, model: null };
  it("vira um grafo válido chat → agente, com a permissão do modo", () => {
    const auto = parseGraph(agentGraphInput({ ...base, mode: "auto" }));
    expect(auto.id).toBe("agente-a1");
    expect(chatMode(auto)).toBe("direct");
    expect(auto.nodes[1]).toMatchObject({ label: "Revisor", systemPrompt: "Revise código.", provider: "claude", permissionMode: "auto" });
    expect(parseGraph(agentGraphInput({ ...base, mode: "ask" })).nodes[1]).toMatchObject({ permissionMode: "manual", allowedTools: ["Read", "Glob", "Grep"] });
    expect(parseGraph(agentGraphInput({ ...base, mode: "readonly", provider: "codex", model: "gpt-x" })).nodes[1]).toMatchObject({ permissionMode: "dontAsk", provider: "codex", model: "gpt-x" });
  });
  it("com internet ligada, pesquisa sem perguntar também em Só ler e Me perguntar (só no Claude)", () => {
    const tools = (p: Partial<Omit<typeof base, "provider">> & { mode: "ask" | "auto" | "readonly"; web?: boolean; provider?: "claude" | "codex" }) => parseGraph(agentGraphInput({ ...base, ...p })).nodes[1];
    expect(tools({ mode: "readonly", web: true })).toMatchObject({ permissionMode: "dontAsk", allowedTools: ["Read", "Glob", "Grep", "WebSearch", "WebFetch"] });
    expect(tools({ mode: "ask", web: true })).toMatchObject({ permissionMode: "manual", allowedTools: ["Read", "Glob", "Grep", "WebSearch", "WebFetch"] });
    expect(tools({ mode: "readonly" })).toMatchObject({ allowedTools: ["Read", "Glob", "Grep"] });
    expect(tools({ mode: "readonly", web: true, provider: "codex" })).toMatchObject({ allowedTools: ["Read", "Glob", "Grep"] });
  });
  it("sem instruções, ainda funciona", () => {
    expect(parseGraph(agentGraphInput({ ...base, purpose: " ", mode: "auto" })).nodes[1]).toMatchObject({ systemPrompt: expect.stringContaining("Ajude") });
  });
});

describe("etapa que chama um agente salvo", () => {
  const profile = { id: "a1", name: "Revisor", purpose: "Revise código.", provider: "codex" as const, model: "gpt-x", mode: "readonly" as const, color: "#000000", icon: "gato", cwd: "/a", isolate: false, createdAt: "" };
  const g = (extra: Record<string, unknown>) =>
    parseGraph({ version: 1, id: "p", name: "p", entry: "s", nodes: [{ id: "s", type: "agent", role: "antigo", systemPrompt: "Veja o login.", agentId: "a1", label: "Revisão", ...extra }] });

  it("vira o agente de agora: propósito, assinatura, modelo e modo; a etapa diz o que fazer", () => {
    expect(resolveAgentRefs(g({}), () => profile).nodes[0]).toMatchObject({
      label: "Revisão",
      agentId: undefined,
      role: "Revisor",
      systemPrompt: "Revise código.\n\nNesta etapa: Veja o login.",
      provider: "codex",
      model: "gpt-x",
      permissionMode: "dontAsk",
      allowedTools: ["Read", "Glob", "Grep"],
    });
  });

  it("no Automático do time, quem pergunta antes de comandos deixa de perguntar; quem só lê continua só lendo", () => {
    const ask = { ...profile, provider: "claude" as const, mode: "ask" as const };
    expect(resolveAgentRefs(g({ forceAuto: true }), () => ask).nodes[0]).toMatchObject({ permissionMode: "auto", allowedTools: [] });
    expect(resolveAgentRefs(g({}), () => ask).nodes[0]).toMatchObject({ permissionMode: "manual" });
    expect(resolveAgentRefs(g({ forceAuto: true }), () => profile).nodes[0]).toMatchObject({ permissionMode: "dontAsk" });
  });

  it("o modelo escolhido na etapa tem prioridade; sem instrução, fica só o propósito", () => {
    const n = resolveAgentRefs(g({ model: "outro", systemPrompt: " " }), () => profile).nodes[0];
    expect(n).toMatchObject({ model: "outro", systemPrompt: "Revise código." });
  });

  it("esforço: o da etapa vale mais que o do agente; sem nenhum, fica o padrão do modelo", () => {
    const withEffort = { ...profile, effort: "high" as const };
    expect(resolveAgentRefs(g({}), () => withEffort).nodes[0]).toMatchObject({ effort: "high" });
    expect(resolveAgentRefs(g({ effort: "low" }), () => withEffort).nodes[0]).toMatchObject({ effort: "low" });
    expect((resolveAgentRefs(g({}), () => profile).nodes[0] as { effort?: string }).effort).toBeUndefined();
    expect(parseGraph(agentGraphInput({ ...withEffort, sonar: undefined })).nodes[1]).toMatchObject({ effort: "high" });
  });

  it("agente apagado é um erro claro; etapa comum não muda", () => {
    expect(() => resolveAgentRefs(g({}), () => undefined)).toThrow(/"Revisão" chama um agente que foi apagado/);
    const plain = parseGraph({ version: 1, id: "p", name: "p", entry: "s", nodes: [{ id: "s", type: "agent", role: "dev", systemPrompt: "x" }] });
    expect(resolveAgentRefs(plain, () => profile).nodes[0]).toBe(plain.nodes[0]);
  });
});
