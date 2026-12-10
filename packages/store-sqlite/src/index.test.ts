import { describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import { reconstructRunState, runGraph } from "@malha/engine";
import { SqliteRunStore } from "./index.js";

describe("SqliteRunStore", () => {
  it("grava a run completa como sink do engine e permite reconstruir os eventos", async () => {
    const store = new SqliteRunStore(":memory:");
    const graph = parseGraph({
      version: 1,
      id: "g",
      name: "g",
      entry: "dev",
      nodes: [
        { id: "dev", type: "agent", role: "dev", systemPrompt: "x" },
        { id: "fim", type: "end" },
      ],
      edges: [{ id: "a", from: "dev", to: "fim" }],
    });

    const res = await runGraph({
      graph,
      task: "tarefa",
      cwd: "/tmp",
      sink: store,
      runner: { run: async () => ({ output: { text: "ok" }, text: "ok", costUsd: 0.25 }) },
    });

    const run = store.getRun(res.runId);
    expect(run).toMatchObject({ graphId: "g", task: "tarefa", status: "completed", costUsd: 0.25 });
    expect(run?.finishedAt).not.toBeNull();

    const events = store.getEvents(res.runId);
    expect(events.map((e) => e.type)).toEqual([
      "run.started",
      "node.started",
      "node.input",
      "node.finished",
      "edge.taken",
      "node.started",
      "node.finished",
      "run.finished",
    ]);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(store.listRuns()).toHaveLength(1);
    store.close();
  });

  it("registra falha com motivo", async () => {
    const store = new SqliteRunStore(":memory:");
    const graph = parseGraph({
      version: 1,
      id: "g",
      name: "g",
      entry: "dev",
      nodes: [{ id: "dev", type: "agent", role: "dev", systemPrompt: "x" }],
    });
    const res = await runGraph({
      graph,
      task: "t",
      cwd: ".",
      sink: store,
      runner: {
        run: async () => {
          throw new Error("boom");
        },
      },
    });
    expect(store.getRun(res.runId)).toMatchObject({ status: "failed", reason: "node_error" });
    store.close();
  });

  it("retoma uma run falha: mesmo runId, eventos continuam a sequência e o status reflete o desfecho final", async () => {
    const store = new SqliteRunStore(":memory:");
    const graph = parseGraph({
      version: 1,
      id: "g",
      name: "g",
      entry: "dev",
      nodes: [
        { id: "dev", type: "agent", role: "dev", systemPrompt: "x" },
        { id: "fim", type: "end" },
      ],
      edges: [{ id: "a", from: "dev", to: "fim" }],
    });
    let calls = 0;
    const runner = {
      run: async () => {
        if (++calls === 1) throw new Error("caiu");
        return { output: { text: "ok" }, text: "ok", costUsd: 0.5 };
      },
    };

    const first = await runGraph({ graph, task: "t", cwd: ".", sink: store, runner });
    expect(store.getRun(first.runId)).toMatchObject({ status: "failed", reason: "node_error" });

    const check = reconstructRunState(graph, store.getEvents(first.runId));
    if (!check.ok) throw new Error(check.reason);
    const second = await runGraph({ graph, task: "t", cwd: ".", sink: store, runner, resume: check.state, runId: first.runId });

    expect(second.runId).toBe(first.runId);
    expect(store.listRuns()).toHaveLength(1);
    const run = store.getRun(first.runId);
    expect(run).toMatchObject({ status: "completed", reason: null, message: null, costUsd: 0.5 });
    const types = store.getEvents(first.runId).map((e) => e.type);
    expect(types).toContain("run.resumed");
    expect(types.filter((t) => t === "run.started")).toHaveLength(1);
    const seqs = store.getEvents(first.runId).map((e) => e.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
    store.close();
  });
});

describe("conversas", () => {
  it("guarda e troca a revisão da conversa (e sem revisão fica null)", () => {
    const db = new SqliteRunStore(":memory:");
    const plain = db.createConversation({ id: "c0", graphId: "g", title: "x", cwd: "/r", workCwd: "/r", workspace: null });
    expect(plain.review).toBeNull();
    const c = db.createConversation({ id: "c1", graphId: "g", title: "PR", cwd: "/r", workCwd: "/w", workspace: null, review: { kind: "pr", number: 42 } });
    expect(c.review).toEqual({ kind: "pr", number: 42 });
    expect(db.updateConversation("c1", { review: { kind: "pr", number: 42, states: { a: "accepted" } } }).review).toEqual({ kind: "pr", number: 42, states: { a: "accepted" } });
    expect(db.updateConversation("c1", { title: "outro" }).review).toEqual({ kind: "pr", number: 42, states: { a: "accepted" } });
  });

  it("cria, guarda mensagens em ordem, atualiza sessões e custo, e lista por pipeline", () => {
    const db = new SqliteRunStore(":memory:");
    const ws = { kind: "worktree" as const, repo: "/r", path: "/w", branch: "malha/chat-1", baseCommit: "abc" };
    const c = db.createConversation({ id: "c1", graphId: "g", title: "Login", cwd: "/r", workCwd: "/w", workspace: ws });
    expect(c).toMatchObject({ id: "c1", workspace: ws, sessions: {}, costUsd: 0, state: "active" });
    db.createConversation({ id: "c2", graphId: "outro", title: "x", cwd: "/r", workCwd: "/r", workspace: null });

    db.addMessage({ conversationId: "c1", role: "user", text: "oi", runId: null, costUsd: 0, status: null });
    const reply = db.addMessage({ conversationId: "c1", role: "assistant", text: "olá", runId: "r1", costUsd: 0.02, status: "completed" });
    expect(reply.seq).toBe(2);
    expect(db.listMessages("c1").map((m) => [m.seq, m.role, m.text])).toEqual([
      [1, "user", "oi"],
      [2, "assistant", "olá"],
    ]);

    const up = db.updateConversation("c1", { sessions: { dev: "s-1" }, costUsd: 0.02, state: "integrated" });
    expect(up).toMatchObject({ sessions: { dev: "s-1" }, costUsd: 0.02, state: "integrated" });
    expect(db.listConversations("g").map((x) => x.id)).toEqual(["c1"]);
    expect(db.listConversations().length).toBe(2);
    db.close();
  });

  it("guarda os tokens da resposta e devolve no histórico; mensagem sem tokens fica sem o campo", () => {
    const db = new SqliteRunStore(":memory:");
    db.createConversation({ id: "c1", graphId: "g", title: "t", cwd: "/r", workCwd: "/r", workspace: null });
    const usage = { input: 10, output: 20, cacheRead: 300, cacheWrite: 40, models: ["claude-haiku-5-5"] };
    db.addMessage({ conversationId: "c1", role: "user", text: "oi", runId: null, costUsd: 0, status: null });
    db.addMessage({ conversationId: "c1", role: "assistant", text: "olá", runId: "r1", costUsd: 0.01, status: "completed", usage });
    const [ask, reply] = db.listMessages("c1");
    expect(ask).not.toHaveProperty("usage");
    expect(reply!.usage).toEqual(usage);
    db.close();
  });

  it("guarda o recibo da resposta e deixa trocar depois (as conferências terminam mais tarde)", () => {
    const db = new SqliteRunStore(":memory:");
    db.createConversation({ id: "c1", graphId: "g", title: "t", cwd: "/r", workCwd: "/r", workspace: null });
    const reply = db.addMessage({ conversationId: "c1", role: "assistant", text: "ok", runId: "r1", costUsd: 0, status: "completed", receipt: { durationMs: 1200, checking: true } });
    expect(db.listMessages("c1")[0]!.receipt).toEqual({ durationMs: 1200, checking: true });
    db.setMessageReceipt("c1", reply.seq, { durationMs: 1200, checks: [] });
    expect(db.listMessages("c1")[0]!.receipt).toEqual({ durationMs: 1200, checks: [] });
    db.close();
  });
});

describe("agentes", () => {
  it("guarda, atualiza, lista e apaga o perfil com as conversas dele; soma o uso por agente", () => {
    const db = new SqliteRunStore(":memory:");
    db.saveAgent({ id: "a1", name: "Dev" });
    db.saveAgent({ id: "a1", name: "Dev 2" });
    expect(db.getAgent("a1")).toEqual({ id: "a1", name: "Dev 2" });
    expect(db.listAgents()).toEqual([{ id: "a1", name: "Dev 2" }]);

    db.createConversation({ id: "c1", graphId: "agente-a1", title: "x", cwd: "/r", workCwd: "/r", workspace: null });
    db.addMessage({ conversationId: "c1", role: "user", text: "oi", runId: null, costUsd: 0, status: null });
    db.addMessage({ conversationId: "c1", role: "assistant", text: "olá", runId: "r", costUsd: 0.25, status: "completed" });
    expect(db.conversationUsage("2000-01-01T00:00:00Z")).toEqual([{ graphId: "agente-a1", requests: 1, costUsd: 0.25 }]);
    expect(db.conversationUsage("2999-01-01T00:00:00Z")).toEqual([]);

    db.deleteAgent("a1", "agente-a1");
    expect(db.getAgent("a1")).toBeUndefined();
    expect(db.listConversations("agente-a1")).toEqual([]);
    expect(db.listMessages("c1")).toEqual([]);
    db.close();
  });
});

describe("gatilhos ativados", () => {
  it("guarda, atualiza e apaga", () => {
    const db = new SqliteRunStore(":memory:");
    db.saveAutomation({ id: "g:t", enabled: true });
    db.saveAutomation({ id: "g:t", enabled: false });
    expect(db.listAutomations()).toEqual([{ id: "g:t", enabled: false }]);
    db.deleteAutomation("g:t");
    expect(db.listAutomations()).toEqual([]);
    db.close();
  });
});

describe("projetos", () => {
  it("guarda, atualiza, lista na ordem de criação e apaga", () => {
    const store = new SqliteRunStore(":memory:");
    store.saveProject({ id: "p1", name: "Loja", repo: "C:/loja" });
    store.saveProject({ id: "p2", name: "Site", repo: "C:/site" });
    store.saveProject({ id: "p1", name: "Loja online", repo: "C:/loja" });
    expect(store.listProjects<{ id: string; name: string }>().map((p) => p.name)).toEqual(["Loja online", "Site"]);
    expect(store.getProject<{ repo: string }>("p2")?.repo).toBe("C:/site");
    store.deleteProject("p1");
    expect(store.listProjects()).toHaveLength(1);
    expect(store.getProject("p1")).toBeUndefined();
  });
});

describe("lições", () => {
  it("guarda por agente, lista as mais novas primeiro, atualiza e apaga", () => {
    const store = new SqliteRunStore(":memory:");
    store.saveLesson({ id: "l1", key: "a1", text: "use inglês", createdAt: "2026-11-01T00:00:00Z" });
    store.saveLesson({ id: "l2", key: "a1", text: "teste tudo", createdAt: "2026-11-02T00:00:00Z" });
    store.saveLesson({ id: "l3", key: "a2", text: "outro", createdAt: "2026-11-03T00:00:00Z" });
    expect(store.listLessons<{ id: string }>("a1").map((l) => l.id)).toEqual(["l2", "l1"]);
    expect(store.listLessons()).toHaveLength(3);
    store.saveLesson({ id: "l1", key: "a1", text: "use inglês nas mensagens", createdAt: "2026-11-01T00:00:00Z" });
    expect(store.getLesson<{ text: string }>("l1")?.text).toBe("use inglês nas mensagens");
    store.deleteLesson("l2");
    expect(store.listLessons("a1")).toHaveLength(1);
    store.deleteLessonsOf("a1");
    expect(store.listLessons("a1")).toHaveLength(0);
    expect(store.listLessons("a2")).toHaveLength(1);
  });
});

describe("linha do tempo", () => {
  it("registro de ações por data e eventos por tipo", () => {
    const store = new SqliteRunStore(":memory:");
    store.addAudit({ id: "a1", at: "2026-11-01T10:00:00Z", kind: "merge", target: "main" });
    store.addAudit({ id: "a2", at: "2026-11-05T10:00:00Z", kind: "pr", url: "https://x" });
    expect(store.listAudit<{ id: string }>("2026-11-02T00:00:00Z").map((a) => a.id)).toEqual(["a2"]);
    expect(store.listAudit<{ id: string }>("2000-01-01T00:00:00Z").map((a) => a.id)).toEqual(["a2", "a1"]);
  });
});

describe("tickets", () => {
  it("guarda o andamento de cada issue por repositório", () => {
    const store = new SqliteRunStore(":memory:");
    store.saveTicket({ id: "C:/loja#1", repo: "C:/loja", status: "working", updatedAt: "2026-11-01T00:00:00Z" });
    store.saveTicket({ id: "C:/loja#2", repo: "C:/loja", status: "pr", updatedAt: "2026-11-02T00:00:00Z" });
    store.saveTicket({ id: "C:/site#1", repo: "C:/site", status: "merged", updatedAt: "2026-11-03T00:00:00Z" });
    store.saveTicket({ id: "C:/loja#1", repo: "C:/loja", status: "merged", updatedAt: "2026-11-04T00:00:00Z" });
    expect(store.listTickets<{ id: string; status: string }>("C:/loja").map((t) => `${t.id}=${t.status}`)).toEqual(["C:/loja#1=merged", "C:/loja#2=pr"]);
    expect(store.getTicket<{ status: string }>("C:/site#1")?.status).toBe("merged");
  });
});
