import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseGraph, type Graph } from "@malha/graph-schema";
import { TriggerManager, type Automation, type TriggerDeps } from "./triggers";

const dirs: string[] = [];
const managers: TriggerManager[] = [];
afterEach(() => {
  for (const m of managers.splice(0)) m.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.useRealTimers();
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "malha-gatilho-"));
  dirs.push(d);
  return d;
};

function graph(trigger: Record<string, unknown>, id = "g"): Graph {
  return parseGraph({
    version: 1,
    id,
    name: "Pipeline",
    entry: "t",
    nodes: [{ id: "t", type: "trigger", label: "Todo dia", task: "revise", cwd: "/p", ...trigger }, { id: "c", type: "command", command: "x" }],
    edges: [{ id: "a", from: "t", to: "c" }],
  });
}

function setup(extra: Partial<TriggerDeps> = {}) {
  const saved: Automation[] = [];
  let clock = new Date(2026, 10, 6, 8, 59).getTime();
  const started: Array<{ id: string; task: string; finish: (s: "completed" | "failed" | "cancelled", m?: string) => void }> = [];
  let busy = false;
  const m = new TriggerManager({
    load: () => saved,
    save: () => undefined,
    start: async (a, task, onDone) => {
      started.push({ id: a.id, task, finish: onDone });
      return `run-${started.length}`;
    },
    isBusy: () => busy,
    changed: () => undefined,
    now: () => clock,
    ...extra,
  });
  managers.push(m);
  m.start();
  return { m, started, setBusy: (b: boolean) => (busy = b), advance: (ms: number) => (clock += ms), setClock: (t: number) => (clock = t) };
}

describe("horário", () => {
  const daily = { kind: "schedule", scheduleMode: "daily", time: "09:00", days: [0, 1, 2, 3, 4, 5, 6] };

  it("dispara na hora, com a tarefa do gatilho, e marca a próxima", async () => {
    const { m, started, advance } = setup();
    await m.activate(graph(daily), "t");
    expect(m.statuses()[0]).toMatchObject({ enabled: true, summary: "Todo dia às 09:00", name: "Todo dia", pipeline: "Pipeline" });
    m.tick();
    expect(started).toHaveLength(0);
    advance(61_000);
    m.tick();
    await vi.waitFor(() => expect(started).toHaveLength(1));
    expect(started[0]!.task).toBe("revise\n\n(Gatilho: horário marcado.)");
    expect(new Date(m.statuses()[0]!.nextRunAt!).getDate()).toBe(7);
    await vi.waitFor(() => expect(m.statuses()[0]).toMatchObject({ lastStatus: "running", lastRunId: "run-1" }));
    started[0]!.finish("completed");
    expect(m.statuses()[0]).toMatchObject({ lastStatus: "completed", lastError: null });
  });

  it("espera a execução em andamento e junta disparos repetidos", async () => {
    const { m, started, advance, setBusy } = setup();
    await m.activate(graph({ kind: "schedule", scheduleMode: "interval", everyMinutes: 1 }), "t");
    setBusy(true);
    advance(61_000);
    m.tick();
    advance(61_000);
    m.tick();
    expect(started).toHaveLength(0);
    setBusy(false);
    await m.pump();
    await m.pump();
    expect(started).toHaveLength(1);
  });

  it("não roda dois ao mesmo tempo: o de outro gatilho espera o primeiro acabar", async () => {
    const { m, started, advance } = setup();
    await m.activate(graph({ kind: "schedule", scheduleMode: "interval", everyMinutes: 1 }, "a"), "t");
    await m.activate(graph({ kind: "schedule", scheduleMode: "interval", everyMinutes: 1 }, "b"), "t");
    advance(61_000);
    m.tick();
    await vi.waitFor(() => expect(started).toHaveLength(1));
    started[0]!.finish("completed");
    await vi.waitFor(() => expect(started).toHaveLength(2));
    expect(started.map((s) => s.id)).toEqual(["a:t", "b:t"]);
  });

  it("pausado não dispara; se nem der para começar, fica registrado por quê", async () => {
    const { m, started, advance } = setup({ start: async () => Promise.reject(new Error("a pasta sumiu")) });
    await m.activate(graph({ kind: "schedule", scheduleMode: "interval", everyMinutes: 1 }), "t");
    await m.setEnabled("g:t", false);
    expect(m.statuses()[0]).toMatchObject({ enabled: false, nextRunAt: null });
    advance(120_000);
    m.tick();
    expect(started).toHaveLength(0);
    await m.setEnabled("g:t", true);
    m.runNow("g:t");
    await vi.waitFor(() => expect(m.statuses()[0]).toMatchObject({ lastStatus: "failed", lastError: "a pasta sumiu" }));
  });

  it("horário que passou com o app fechado não roda atrasado", () => {
    const a: Automation = { id: "g:t", graphId: "g", nodeId: "t", graph: graph(daily), enabled: true, token: "x", nextRunAt: new Date(2020, 0, 1).toISOString(), lastRunAt: null, lastRunId: null, lastStatus: "running", lastError: null };
    const started: string[] = [];
    const m = new TriggerManager({
      load: () => [a],
      save: () => undefined,
      start: async (x) => (started.push(x.id), "r"),
      isBusy: () => false,
      changed: () => undefined,
      now: () => new Date(2026, 10, 6, 8, 0).getTime(),
    });
    managers.push(m);
    m.start();
    m.tick();
    expect(started).toEqual([]);
    expect(a.lastStatus).toBeNull();
    expect(new Date(a.nextRunAt!).getHours()).toBe(9);
  });
});

describe("webhook", () => {
  it("só dispara com POST no endereço certo, e o corpo vai como dado", async () => {
    const { m, started } = setup();
    await m.activate(graph({ kind: "webhook" }), "t");
    const url = m.statuses()[0]!.webhookUrl!;
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/gatilho\/[\w-]{20,}$/);

    expect((await fetch(url)).status).toBe(404);
    expect((await fetch(`${new URL(url).origin}/gatilho/errado`, { method: "POST" })).status).toBe(404);
    expect(started).toHaveLength(0);

    const res = await fetch(url, { method: "POST", body: '{"evento":"deploy"}' });
    expect(res.status).toBe(202);
    await vi.waitFor(() => expect(started).toHaveLength(1));
    expect(started[0]!.task).toContain("<dados>\n{\"evento\":\"deploy\"}\n</dados>");

    // Atualizar o pipeline mantém o endereço; pausado recusa; remover desliga.
    started[0]!.finish("completed");
    await m.activate(graph({ kind: "webhook", task: "outra" }), "t");
    expect(m.statuses()[0]!.webhookUrl).toBe(url);
    await m.setEnabled("g:t", false);
    await m.setEnabled("g:t", true);
    await m.remove("g:t");
    expect(m.statuses()).toEqual([]);
    await expect(fetch(url, { method: "POST" })).rejects.toThrow();
  });
});

describe("arquivo", () => {
  it("dispara quando um arquivo que combina muda, e ignora o resto", async () => {
    const dir = tmp();
    const { m, started } = setup({ now: () => Date.now() });
    await m.activate(graph({ kind: "file", cwd: dir, pattern: "*.ts" }), "t");
    await new Promise((r) => setTimeout(r, 200));
    writeFileSync(join(dir, "nota.md"), "x");
    writeFileSync(join(dir, "a.ts"), "x");
    await vi.waitFor(() => expect(started).toHaveLength(1), { timeout: 8000 });
    expect(started[0]!.task).toContain("o arquivo a.ts mudou");

    // A própria execução mexendo na pasta não dispara de novo.
    writeFileSync(join(dir, "b.ts"), "x");
    started[0]!.finish("completed");
    writeFileSync(join(dir, "c.ts"), "x");
    await new Promise((r) => setTimeout(r, 3500));
    expect(started).toHaveLength(1);
  }, 20_000);

  it("pasta que não existe vira um erro explicado", async () => {
    const { m } = setup();
    await m.activate(graph({ kind: "file", cwd: join(tmp(), "nao-existe") }), "t");
    expect(m.statuses()[0]!.lastError).toMatch(/não consegui observar a pasta/);
  });
});
