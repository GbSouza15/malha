import { describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import { callResultText, describeCallee, mergeChanges } from "./calls.js";
import { runGraph } from "./executor.js";
import type { AgentRunRequest, AgentRunResult, AgentRunner, NodeChanges, RunEvent, WorkspaceTracker } from "./types.js";

const agent = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: "agent", role: id, systemPrompt: `você é ${id}`, ...extra });

const collect = () => {
  const events: RunEvent[] = [];
  return { events, sink: { emit: (e: RunEvent) => void events.push(e) } };
};

type Script = (req: AgentRunRequest) => Promise<Partial<AgentRunResult> | void> | Partial<AgentRunResult> | void;

/** Runner falso: cada nó tem um roteiro (pode chamar as ferramentas que recebeu). Anota o que recebeu. */
class Scripted implements AgentRunner {
  seen: AgentRunRequest[] = [];
  constructor(private readonly scripts: Record<string, Script> = {}) {}
  async run(req: AgentRunRequest): Promise<AgentRunResult> {
    this.seen.push(req);
    const r = (await this.scripts[req.node.id]?.(req)) ?? {};
    return { output: { text: `${req.node.id} ok` }, text: `${req.node.id} ok`, costUsd: 0.01, ...r };
  }
  of(id: string) {
    return this.seen.filter((r) => r.node.id === id);
  }
}

const tool = (req: AgentRunRequest, name: string) => {
  const t = req.tools?.find((x) => x.name === name);
  if (!t) throw new Error(`sem a ferramenta ${name}: ${req.tools?.map((x) => x.name).join(", ")}`);
  // As ferramentas de chamada sempre respondem com texto.
  return { ...t, run: async (input: string) => String(await t.run(input)) };
};

describe("chat direto (ligação comum)", () => {
  const graph = parseGraph({
    version: 1,
    id: "c",
    name: "c",
    entry: "chat",
    nodes: [{ id: "chat", type: "chat" }, agent("dev"), { id: "teste", type: "command", command: "node -e \"console.log('ok')\"" }],
    edges: [
      { id: "a", from: "chat", to: "dev" },
      { id: "b", from: "dev", to: "teste" },
      { id: "c", from: "teste", to: "chat" },
    ],
  });

  it("a mensagem vai para o agente, o fluxo segue e voltar ao chat encerra o pedido", async () => {
    const { events, sink } = collect();
    const runner = new Scripted();
    const res = await runGraph({ graph, task: "adicione um botão", cwd: ".", runner, sink });
    expect(res.status).toBe("completed");
    expect(runner.of("dev")).toHaveLength(1);
    expect(runner.of("dev")[0]!.prompt).toContain("adicione um botão");
    // O chat só repassa: o agente não recebe "saída do nó anterior".
    expect(runner.of("dev")[0]!.prompt).not.toContain("Saída do nó anterior");
    expect(runner.of("dev")[0]!.tools).toBeUndefined();
    expect(events.filter((e) => e.type === "node.started").map((e) => (e as { nodeId: string }).nodeId)).toEqual(["chat", "dev", "teste"]);
  });

  it("memória: continua a sessão de cada agente e guarda a nova", async () => {
    const saved: Record<string, string> = {};
    const memoryFor = (id: string) => (id === "dev" ? { resume: saved[id], save: (s: string) => (saved[id] = s) } : undefined);
    let n = 0;
    const runner = new Scripted({ dev: () => ({ sessionId: `sessao-${++n}` }) });
    await runGraph({ graph, task: "um", cwd: ".", runner, memoryFor });
    await runGraph({ graph, task: "dois", cwd: ".", runner, memoryFor });
    expect(runner.of("dev").map((r) => r.session)).toEqual([{}, { resume: "sessao-1" }]);
    expect(saved).toEqual({ dev: "sessao-2" });
  });

  it("sem memória (modo pipeline), o pedido não leva sessão", async () => {
    const runner = new Scripted();
    await runGraph({ graph, task: "um", cwd: ".", runner });
    expect(runner.of("dev")[0]!.session).toBeUndefined();
  });
});

describe("chat com equipe (pode chamar)", () => {
  const graph = parseGraph({
    version: 1,
    id: "e",
    name: "e",
    entry: "chat",
    nodes: [
      { id: "chat", type: "chat", instructions: "seja breve" },
      agent("dev", { label: "Dev" }),
      agent("rev", { label: "Revisor" }),
      { id: "teste", type: "command", label: "Testes", command: "node -e \"console.log('3 passando')\"" },
    ],
    edges: [
      { id: "a", from: "chat", to: "dev", kind: "call" },
      { id: "b", from: "chat", to: "rev", kind: "call" },
      // Regra: tudo que o Dev faz sempre passa pelos testes.
      { id: "c", from: "dev", to: "teste" },
    ],
  });

  it("o chat vira coordenador: chama o Dev, o fluxo segue a regra e o resultado volta para ele", async () => {
    const { events, sink } = collect();
    let devResult = "";
    const runner = new Scripted({
      chat: async (req) => {
        devResult = await tool(req, "chamar_dev").run("crie soma.js");
        return { output: { text: "Pronto: criei soma.js e os testes passaram." }, text: "Pronto" };
      },
    });
    const res = await runGraph({ graph, task: "quero uma soma", cwd: ".", runner, sink });
    expect(res.status).toBe("completed");

    const coord = runner.of("chat")[0]!;
    expect(coord.node.role).toBe("coordenador da conversa");
    expect(coord.node.systemPrompt).toContain("seja breve");
    expect(coord.node.systemPrompt).toContain("sempre passa por: Testes");
    expect(coord.node.allowedTools).toEqual(["Read", "Glob", "Grep"]);
    expect(coord.tools?.map((t) => t.name)).toEqual(["chamar_dev", "chamar_rev"]);

    // O Dev recebe a tarefa e o pedido do coordenador; depois dele, os testes rodam (regra) e o que volta é o resultado do fim.
    expect(runner.of("dev")[0]!.prompt).toContain("crie soma.js");
    expect(devResult).toContain("3 passando");
    expect(res.outputs["chat"]).toEqual({ text: "Pronto: criei soma.js e os testes passaram." });

    const call = events.filter((e) => e.type === "call.started" || e.type === "call.finished");
    expect(call).toEqual([
      expect.objectContaining({ type: "call.started", callId: "call:1", from: "chat", to: "dev", request: "crie soma.js" }),
      expect.objectContaining({ type: "call.finished", callId: "call:1", ok: true }),
    ]);
    // Os eventos do chamado ficam no ramo da chamada; os do coordenador, na linha principal.
    expect(events.filter((e) => e.type === "node.started" && e.branch === "call:1").map((e) => (e as { nodeId: string }).nodeId)).toEqual(["dev", "teste"]);
    expect(events.find((e) => e.type === "node.started" && (e as { nodeId: string }).nodeId === "chat")?.branch).toBeUndefined();
  });

  it("chamado de novo no mesmo pedido, com memória: só o pedido novo (a sessão já tem a tarefa)", async () => {
    const saved: Record<string, string> = {};
    const memoryFor = (id: string) => (id === "dev" ? { resume: saved[id], save: (s: string) => (saved[id] = s) } : undefined);
    let n = 0;
    const runner = new Scripted({
      dev: () => ({ sessionId: `s${++n}` }),
      chat: async (req) => {
        await tool(req, "chamar_dev").run("crie soma.js");
        await tool(req, "chamar_dev").run("agora a subtração");
      },
    });
    await runGraph({ graph, task: "quero uma calculadora", cwd: ".", runner, memoryFor });
    const [first, second] = runner.of("dev");
    expect(first!.prompt).toContain("quero uma calculadora");
    expect(second!.session).toEqual({ resume: "s1" });
    expect(second!.prompt).not.toContain("quero uma calculadora");
    expect(second!.prompt).toContain("De volta a esta etapa");
    expect(second!.prompt).toContain("agora a subtração");
  });

  it("chamado por outro agente: uma mensagem longa da pessoa vai cortada; o pedido de quem chamou vai inteiro", async () => {
    const runner = new Scripted({
      chat: async (req) => {
        await tool(req, "chamar_dev").run("corrija o erro da linha 3 do log");
      },
    });
    const longo = `log:\n${"x".repeat(5000)}`;
    await runGraph({ graph, task: longo, cwd: ".", runner });
    const dev = runner.of("dev")[0]!.prompt;
    expect(dev.length).toBeLessThan(2500);
    expect(dev).toContain("a mensagem continua");
    expect(dev).toContain("corrija o erro da linha 3 do log");
    // Quem conversa com a pessoa recebe a mensagem inteira.
    expect(runner.of("chat")[0]!.prompt).toContain(longo);
  });

  it("falha do chamado volta como resultado; a run não cai", async () => {
    let got = "";
    const runner = new Scripted({
      dev: () => {
        throw new Error("o claude caiu");
      },
      chat: async (req) => {
        got = await tool(req, "chamar_dev").run("x");
      },
    });
    const res = await runGraph({ graph, task: "t", cwd: ".", runner });
    expect(res.status).toBe("completed");
    expect(got).toMatch(/^A chamada falhou: nó "dev": o claude caiu/);
  });

  it("teto de chamadas por execução", async () => {
    const limited = parseGraph({ ...graph, limits: { maxVisitsPerNode: 5, maxCalls: 1 } });
    const got: string[] = [];
    const runner = new Scripted({
      chat: async (req) => {
        got.push(await tool(req, "chamar_rev").run("revise"));
        got.push(await tool(req, "chamar_rev").run("de novo"));
      },
    });
    await runGraph({ graph: limited, task: "t", cwd: ".", runner });
    expect(runner.of("rev")).toHaveLength(1);
    expect(got[1]).toMatch(/Limite de 1 chamadas/);
  });
});

describe("agente chamando agente", () => {
  it("num pipeline comum, o Dev pede revisão; quem está esperando não pode ser chamado de volta", async () => {
    const graph = parseGraph({
      version: 1,
      id: "p",
      name: "p",
      entry: "dev",
      nodes: [agent("dev"), agent("rev"), { id: "fim", type: "end" }],
      edges: [
        { id: "a", from: "dev", to: "fim" },
        { id: "b", from: "dev", to: "rev", kind: "call" },
        { id: "c", from: "rev", to: "dev", kind: "call" },
      ],
    });
    let review = "";
    const runner = new Scripted({
      dev: async (req) => {
        review = await tool(req, "chamar_rev").run("revise o diff");
      },
      rev: () => ({ output: { text: "aprovado" }, text: "aprovado" }),
    });
    const res = await runGraph({ graph, task: "t", cwd: ".", runner });
    expect(res.status).toBe("completed");
    expect(review).toBe("aprovado");
    // Dentro da chamada, o Revisor não recebe "chamar_dev" (o Dev está esperando por ele).
    expect(runner.of("rev")[0]!.tools).toBeUndefined();
    // Fora de uma chamada, o Revisor poderia chamar o Dev: as ligações "pode chamar" não viram caminhos do fluxo.
    expect(res.outputs["fim"]).toEqual({ text: "dev ok" });
  });

  it("o que o chamado mexe nos arquivos fica com ele, não com quem chamou", async () => {
    const graph = parseGraph({
      version: 1,
      id: "f",
      name: "f",
      entry: "dev",
      nodes: [agent("dev"), agent("rev")],
      edges: [{ id: "b", from: "dev", to: "rev", kind: "call" }],
    });
    const files: Record<string, number> = {};
    const tracker: WorkspaceTracker = {
      snapshot: async () => JSON.stringify(files),
      diff: async (a, b) => {
        const A = JSON.parse(a) as Record<string, number>;
        const B = JSON.parse(b) as Record<string, number>;
        const changed = Object.keys(B).filter((k) => A[k] !== B[k]);
        if (!changed.length) return null;
        return { files: changed.map((path) => ({ path, additions: 1, deletions: 0, binary: false })), additions: changed.length, deletions: 0, patch: "", truncated: false };
      },
    };
    const runner = new Scripted({
      dev: async (req) => {
        files["a.js"] = 1;
        await tool(req, "chamar_rev").run("revise");
        files["c.js"] = 1;
      },
      rev: () => void (files["b.js"] = 1),
    });
    const { events, sink } = collect();
    await runGraph({ graph, task: "t", cwd: ".", runner, sink, workspace: tracker });
    const changesOf = (id: string) =>
      (events.find((e) => e.type === "node.finished" && (e as { nodeId: string }).nodeId === id) as { changes?: NodeChanges } | undefined)?.changes?.files.map((f) => f.path);
    expect(changesOf("rev")).toEqual(["b.js"]);
    expect(changesOf("dev")?.sort()).toEqual(["a.js", "c.js"]);
  });
});

describe("partes puras", () => {
  it("texto do resultado por tipo de bloco", () => {
    const n = { id: "x", type: "command", command: "x" } as never;
    expect(callResultText(n, { text: "feito" })).toBe("feito");
    expect(callResultText(n, { passou: false, resumo: "✗ Testes: 1 falhando", problemas: ["a.test.js: esperado 2"] })).toBe(
      "Reprovou.\n✗ Testes: 1 falhando\nProblemas:\n- a.test.js: esperado 2",
    );
    expect(callResultText(n, { ok: false, exitCode: 1, stdout: "", stderr: "erro feio", timedOut: false })).toBe("Falhou (código 1).\nerro feio");
    expect(callResultText(n, { approved: true, comment: "ok" })).toBe("Aprovado: ok.");
  });

  it("descrição avisa as regras que vêm depois do bloco", () => {
    const g = parseGraph({
      version: 1,
      id: "d",
      name: "d",
      entry: "dev",
      nodes: [agent("dev", { label: "Dev" }), { id: "v", type: "check", label: "Verificação", checks: [{ kind: "tests" }] }, agent("rev", { label: "Revisor" })],
      edges: [
        { id: "a", from: "dev", to: "v" },
        { id: "b", from: "v", to: "rev" },
      ],
    });
    expect(describeCallee(g.nodes[0]!, g)).toContain("sempre passa por: Verificação → Revisor");
  });

  it("junta mudanças de vários trechos", () => {
    const part = (path: string, add: number): NodeChanges => ({ files: [{ path, additions: add, deletions: 0, binary: false }], additions: add, deletions: 0, patch: `diff ${path}\n`, truncated: false });
    expect(mergeChanges([part("a", 1), null, part("a", 2), part("b", 3)])).toEqual({
      files: [
        { path: "a", additions: 3, deletions: 0, binary: false },
        { path: "b", additions: 3, deletions: 0, binary: false },
      ],
      additions: 6,
      deletions: 0,
      patch: "diff a\ndiff a\ndiff b\n",
      truncated: false,
    });
    expect(mergeChanges([])).toBeUndefined();
  });
});

describe("schema do chat", () => {
  const base = { version: 1, id: "s", name: "s", entry: "chat" };
  it("recusa misturar ligação comum e 'pode chamar' no chat, entrada errada e condição em chamada", () => {
    const bad = (g: unknown) => () => parseGraph(g);
    expect(
      bad({ ...base, nodes: [{ id: "chat", type: "chat" }, agent("a"), agent("b")], edges: [{ id: "1", from: "chat", to: "a" }, { id: "2", from: "chat", to: "b", kind: "call" }] }),
    ).toThrow(/não as duas/);
    expect(bad({ ...base, entry: "a", nodes: [{ id: "chat", type: "chat" }, agent("a")], edges: [{ id: "1", from: "chat", to: "a" }] })).toThrow(/a entrada é o chat/);
    expect(
      bad({ ...base, entry: "a", nodes: [agent("a"), agent("b")], edges: [{ id: "1", from: "a", to: "b", kind: "call", condition: { path: "x", equals: true } }] }),
    ).toThrow(/não tem condição/);
    expect(bad({ ...base, nodes: [{ id: "chat", type: "chat" }], edges: [] })).toThrow(/ligue o chat/);
  });
});

describe("gatilho", () => {
  const trigger = { id: "g", type: "trigger", kind: "schedule", task: "faça", cwd: "/p" };
  it("é só um começo: o agente recebe a tarefa, sem saída nenhuma do gatilho", async () => {
    const graph = parseGraph({ version: 1, id: "t", name: "t", entry: "g", nodes: [trigger, agent("dev")], edges: [{ id: "a", from: "g", to: "dev" }] });
    const runner = new Scripted();
    const res = await runGraph({ graph, task: "tarefa do gatilho", cwd: ".", runner });
    expect(res.status).toBe("completed");
    expect(runner.of("dev")[0]!.prompt).toContain("tarefa do gatilho");
    expect(runner.of("dev")[0]!.prompt).not.toContain("Saída do nó anterior");
  });

  it("nada entra nele, precisa de saída e não se mistura com conversa", () => {
    const base = { version: 1, id: "t", name: "t", entry: "g" };
    expect(() => parseGraph({ ...base, nodes: [trigger, agent("dev")], edges: [{ id: "a", from: "g", to: "dev" }, { id: "b", from: "dev", to: "g" }] })).toThrow(/ele é um começo/);
    expect(() => parseGraph({ ...base, nodes: [trigger], edges: [] })).toThrow(/ligue o gatilho/);
    expect(() =>
      parseGraph({ ...base, entry: "c", nodes: [trigger, { id: "c", type: "chat" }, agent("dev")], edges: [{ id: "a", from: "g", to: "dev" }, { id: "b", from: "c", to: "dev" }] }),
    ).toThrow(/não usa gatilho/);
  });

  it("anotações ficam no arquivo e o engine as ignora", async () => {
    const graph = parseGraph({
      version: 1,
      id: "n",
      name: "n",
      entry: "dev",
      nodes: [agent("dev")],
      annotations: [
        { id: "a1", type: "note", x: 1, y: 2, w: 100, h: 80, text: "lembrete" },
        { id: "a2", type: "drawing", x: 0, y: 0, w: 10, h: 10, points: [0, 0, 5, 5] },
      ],
    });
    expect(graph.annotations).toHaveLength(2);
    expect((await runGraph({ graph, task: "x", cwd: ".", runner: new Scripted() })).status).toBe("completed");
  });
});

describe("passagens (quem foi chamado chama outro)", () => {
  const graph = parseGraph({
    version: 1,
    id: "p",
    name: "p",
    entry: "chat",
    nodes: [{ id: "chat", type: "chat" }, agent("lead"), agent("dev"), agent("tests"), agent("sec")],
    edges: [
      { id: "c", from: "chat", to: "lead" },
      { id: "l1", from: "lead", to: "dev", kind: "call" },
      { id: "p1", from: "dev", to: "tests", kind: "call" },
      { id: "p2", from: "dev", to: "sec", kind: "call" },
    ],
    limits: { maxVisitsPerNode: 5, maxCalls: 12, maxHandoffs: 1 },
  });

  it("depois do teto, quem foi chamado não passa para mais ninguém; o líder continua chamando", async () => {
    const got: string[] = [];
    const runner = new Scripted({
      lead: async (req) => {
        await tool(req, "chamar_dev").run("faça");
      },
      dev: async (req) => {
        got.push(await tool(req, "chamar_tests").run("teste"));
        got.push(await tool(req, "chamar_sec").run("confira"));
      },
    });
    const { events, sink } = collect();
    const res = await runGraph({ graph, task: "t", cwd: ".", runner, sink });
    expect(res.status).toBe("completed");
    expect(runner.of("tests")).toHaveLength(1);
    expect(runner.of("sec")).toHaveLength(0);
    expect(got[1]).toMatch(/Limite de 1 passagens/);
    // A passagem aparece como chamada dentro do ramo de quem foi chamado.
    const passed = events.find((e) => e.type === "call.started" && e.from === "dev");
    expect(passed && "branch" in passed && passed.branch).toMatch(/^call:/);
  });
});
