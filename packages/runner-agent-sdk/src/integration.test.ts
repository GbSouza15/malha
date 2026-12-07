import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parseGraph, type AgentNode } from "@malha/graph-schema";
import type { AgentProgress } from "@malha/engine/types";
import { AgentSdkRunner } from "./index.js";
import { startFakeAnthropic, type FakeAnthropic } from "./fake-anthropic.js";

// Integração de verdade: o SDK e o binário do Claude Code reais, falando com uma API Messages FALSA
// local (veja fake-anthropic.ts). Sem rede, sem custo e sem chave real.

const KEY = "sk-ant-api03-chave-de-teste-do-cliente";
let fake: FakeAnthropic;
let work: string;
let cfg: string;

beforeAll(async () => {
  fake = await startFakeAnthropic([KEY]);
});
afterAll(async () => {
  await fake.close();
});
beforeEach(() => {
  // Caminho longo de verdade: no runner do GitHub o TEMP vem curto (RUNNER~1) e o Claude Code, comparando com o
  // caminho longo, acharia que o arquivo está fora da pasta de trabalho e recusaria a escrita.
  work = realpathSync.native(mkdtempSync(join(tmpdir(), "malha-sdk-work-")));
  cfg = realpathSync.native(mkdtempSync(join(tmpdir(), "malha-sdk-cfg-")));
  fake.seen.length = 0;
});
afterEach(() => {
  rmSync(work, { recursive: true, force: true });
  rmSync(cfg, { recursive: true, force: true });
});

const node = (extra: Record<string, unknown> = {}): AgentNode =>
  parseGraph({
    version: 1,
    id: "g",
    name: "g",
    entry: "a",
    nodes: [{ id: "a", type: "agent", role: "dev", systemPrompt: "Faça o pedido.", ...extra }],
  }).nodes[0] as AgentNode;

const makeRunner = (key: string | undefined = KEY) =>
  new AgentSdkRunner({
    apiKey: () => key,
    configDir: cfg,
    baseUrl: fake.url,
    defaultModel: "haiku",
    // Isola o teste do ambiente da máquina (login, variáveis do app Claude): o runner já limpa ANTHROPIC_/CLAUDE*.
    baseEnv: process.env,
  });

const messageRequests = () => fake.seen.filter((s) => s.path.endsWith("/v1/messages"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("AgentSdkRunner com o SDK e o binário reais (API falsa)", () => {
  it("responde com texto e autentica SÓ com a chave do cliente (x-api-key), sem Authorization/OAuth", async () => {
    const res = await makeRunner().run({ node: node(), prompt: "diga ok", cwd: work });
    expect(res.output).toEqual({ text: "ok" });
    expect(res.costUsd).toBeGreaterThan(0);

    const reqs = messageRequests();
    expect(reqs.length).toBeGreaterThan(0);
    for (const r of reqs) {
      expect(r.headers["x-api-key"]).toBe(KEY);
      expect(r.headers["authorization"]).toBeUndefined();
    }
  }, 60_000);

  it("a ferramenta liberada funciona: o agente escreve o arquivo na pasta de trabalho e o passo é reportado", async () => {
    const target = join(work, "saida.txt").replaceAll("\\", "/");
    const steps: AgentProgress[] = [];
    const res = await makeRunner().run({
      node: node({ allowedTools: ["Write"], permissionMode: "acceptEdits" }),
      prompt: `ESCREVER ${target} ola-do-agente`,
      cwd: work,
      onProgress: (p) => steps.push(p),
    });
    expect(res.output).toEqual({ text: "feito" });
    expect(readFileSync(join(work, "saida.txt"), "utf8")).toBe("ola-do-agente");
    expect(steps.some((s) => s.kind === "tool" && s.text.startsWith("Write "))).toBe(true);
  }, 60_000);

  it("mensagem da pessoa no meio do trabalho chega ao modelo na mesma sessão, e o runner termina depois de responder", async () => {
    const target = join(work, "saida.txt").replaceAll("\\", "/");
    const notes: string[] = [];
    const listeners = new Set<() => void>();
    const followUps = { take: () => notes.splice(0), onArrive: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)) };
    let pushed = false;
    const res = await makeRunner().run({
      node: node({ allowedTools: ["Write"], permissionMode: "acceptEdits" }),
      prompt: `ESCREVER ${target} primeiro`,
      cwd: work,
      followUps,
      onProgress: (p) => {
        // A pessoa escreve assim que ele começa a usar a ferramenta
        if (!pushed && p.kind === "tool") {
          pushed = true;
          notes.push("agora diga oi");
          for (const l of listeners) l();
        }
      },
    });
    expect(pushed).toBe(true);
    expect(["feito", "ok"]).toContain(res.text);
    const sawNote = messageRequests().some((r) => JSON.stringify(r.body?.["messages"] ?? []).includes("agora diga oi"));
    expect(sawNote).toBe(true);
    expect(readFileSync(join(work, "saida.txt"), "utf8")).toBe("primeiro");
  }, 60_000);

  it("a ferramenta NÃO liberada é recusada: mesmo que o modelo peça Write, nada é escrito", async () => {
    const target = join(work, "proibido.txt").replaceAll("\\", "/");
    await makeRunner().run({
      node: node({ allowedTools: ["Read"], permissionMode: "dontAsk" }),
      prompt: `ESCREVER ${target} nao-deveria-existir`,
      cwd: work,
    });
    expect(existsSync(join(work, "proibido.txt"))).toBe(false);
  }, 60_000);

  it("sem nenhuma ferramenta declarada o agente não consegue escrever", async () => {
    const target = join(work, "nada.txt").replaceAll("\\", "/");
    await makeRunner().run({ node: node(), prompt: `ESCREVER ${target} x`, cwd: work });
    expect(existsSync(join(work, "nada.txt"))).toBe(false);
  }, 60_000);

  it("saída estruturada: devolve o JSON validado pelo schema do nó", async () => {
    const outputSchema = {
      type: "object",
      properties: { approved: { type: "boolean" }, issues: { type: "array", items: { type: "string" } } },
      required: ["approved", "issues"],
    };
    const res = await makeRunner().run({ node: node({ outputSchema }), prompt: "Revise e responda em JSON", cwd: work });
    expect(res.output).toEqual({ approved: true, issues: [] });
  }, 60_000);

  it("chave recusada pela API: mensagem clara em português", async () => {
    await expect(makeRunner("sk-ant-api03-chave-invalida").run({ node: node(), prompt: "oi", cwd: work })).rejects.toThrow(/recusou a API key/);
  }, 60_000);

  it("não herda o login nem as variáveis do ambiente: mesmo com ANTHROPIC_API_KEY alheia no ambiente, vale a do cliente", async () => {
    const polluted = { ...process.env, ANTHROPIC_API_KEY: "sk-ant-api03-do-ambiente-alheio", ANTHROPIC_BASE_URL: "http://127.0.0.1:9/inexistente" };
    const runner = new AgentSdkRunner({ apiKey: () => KEY, configDir: cfg, baseUrl: fake.url, defaultModel: "haiku", baseEnv: polluted });
    const res = await runner.run({ node: node(), prompt: "diga ok", cwd: work });
    expect(res.output).toEqual({ text: "ok" });
    for (const r of messageRequests()) expect(r.headers["x-api-key"]).toBe(KEY);
  }, 60_000);

  it("cancelar durante uma ferramenta: rejeita como cancelada e não deixa processo órfão", async () => {
    const pidFile = join(work, "pid.txt").replaceAll("\\", "/");
    const ac = new AbortController();
    const p = makeRunner().run({
      node: node({ allowedTools: ["Bash"], permissionMode: "dontAsk" }),
      prompt: `DORMIR ${pidFile}`,
      cwd: work,
      signal: ac.signal,
    });
    // espera o processo da ferramenta nascer e gravar o pid
    for (let i = 0; i < 300 && !existsSync(join(work, "pid.txt")); i++) await sleep(100);
    expect(existsSync(join(work, "pid.txt"))).toBe(true);
    await sleep(100);
    const pid = Number(readFileSync(join(work, "pid.txt"), "utf8"));
    expect(alive(pid)).toBe(true);

    ac.abort();
    await expect(p).rejects.toThrow("execução cancelada");
    await sleep(1500);
    expect(alive(pid)).toBe(false);
  }, 90_000);
});

describe("outro provedor (gateway compatível com a Anthropic)", () => {
  it("a chave vai como token (Bearer), sem x-api-key, e todo pedido usa o modelo do provedor", async () => {
    const gw = await startFakeAnthropic([]);
    try {
      const runner = new AgentSdkRunner({
        apiKey: () => "sk-or-v1-chave-do-provedor",
        configDir: cfg,
        baseUrl: gw.url,
        gateway: { model: "openai/gpt-5" },
        baseEnv: process.env,
      });
      const res = await runner.run({ node: node({ model: "sonnet" }), prompt: "diga ok", cwd: work });
      expect(res.output).toEqual({ text: "ok" });
      const reqs = gw.seen.filter((s) => s.path.endsWith("/v1/messages"));
      expect(reqs.length).toBeGreaterThan(0);
      for (const r of reqs) {
        expect(r.headers["authorization"]).toBe("Bearer sk-or-v1-chave-do-provedor");
        expect(r.headers["x-api-key"] ?? "").toBe("");
        expect((r.body as { model?: string } | undefined)?.model).toBe("openai/gpt-5");
      }
    } finally {
      await gw.close();
    }
  }, 60_000);
});
