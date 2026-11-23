import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readClaudeLine, readCodexLine, readLinesFrom, resetUsageLogCache, scanUsageLogs, Tally } from "./usage-logs";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "malha-usage-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  resetUsageLogCache();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const now = Date.now();
const iso = (msAgo: number) => new Date(now - msAgo).toISOString();

const claude = (id: string, msAgo: number, usage: Record<string, unknown>, model = "claude-opus-5-5") =>
  JSON.stringify({ type: "assistant", timestamp: iso(msAgo), requestId: `req-${id}`, message: { id: `msg-${id}`, model, usage } });

const codexTokens = (msAgo: number, total: number, last: Record<string, number>) =>
  JSON.stringify({ timestamp: iso(msAgo), type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { total_tokens: total }, last_token_usage: last } } });

describe("registros do Claude", () => {
  it("soma por modelo, conta cada resposta uma vez e separa o cache", () => {
    const t = new Tally();
    const seen = new Set<string>();
    const u = { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 5000, output_tokens: 50 };
    readClaudeLine(claude("a", 1000, u), seen, 0, t);
    readClaudeLine(claude("a", 1000, u), seen, 0, t); // mesma resposta, outro bloco
    readClaudeLine(claude("b", 1000, { input_tokens: 1, output_tokens: 2 }), seen, 0, t);
    readClaudeLine(claude("c", 1000, { input_tokens: 9, output_tokens: 9 }, "<synthetic>"), seen, 0, t);
    readClaudeLine('{"type":"user","message":{"usage":"nao"}}', seen, 0, t);
    readClaudeLine("não é json mas tem \"usage\"", seen, 0, t);
    expect(t.list()).toEqual([expect.objectContaining({ model: "claude-opus-5-5", input: 111, output: 52, cacheRead: 5000, responses: 2 })]);
  });

  it("separa a escrita no cache por duração (o que não vier dividido conta como 5 minutos)", () => {
    const t = new Tally();
    const seen = new Set<string>();
    readClaudeLine(claude("a", 1000, { input_tokens: 5, cache_creation_input_tokens: 300, cache_creation: { ephemeral_5m_input_tokens: 100, ephemeral_1h_input_tokens: 200 }, output_tokens: 1 }), seen, 0, t);
    readClaudeLine(claude("b", 1000, { input_tokens: 5, cache_creation_input_tokens: 40, output_tokens: 1 }), seen, 0, t);
    expect(t.list()).toEqual([expect.objectContaining({ input: 350, cacheWrite5m: 140, cacheWrite1h: 200 })]);
  });

  it("ignora o que é anterior ao período", () => {
    const t = new Tally();
    readClaudeLine(claude("a", 10_000, { input_tokens: 1, output_tokens: 1 }), new Set(), now - 5000, t);
    expect(t.list()).toEqual([]);
  });
});

describe("registros do Codex", () => {
  it("usa o modelo do turno, desconta o cache da entrada e ignora o token_count repetido", () => {
    const t = new Tally();
    const state = { model: "?", lastTotal: 0 };
    readCodexLine(JSON.stringify({ timestamp: iso(1000), type: "turn_context", payload: { model: "gpt-6-luna" } }), state, 0, t);
    const last = { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 30 };
    readCodexLine(codexTokens(900, 1030, last), state, 0, t);
    readCodexLine(codexTokens(800, 1030, last), state, 0, t); // repetido: o total não andou
    readCodexLine(JSON.stringify({ timestamp: iso(700), type: "event_msg", payload: { type: "token_count", info: null } }), state, 0, t);
    expect(t.list()).toEqual([expect.objectContaining({ model: "gpt-6-luna", input: 200, output: 30, cacheRead: 800, responses: 1 })]);
  });
});

describe("varredura", () => {
  it("lê as pastas (com subpastas), junta por dia e modelo e relê o arquivo só se ele mudou", async () => {
    const root = tmp();
    mkdirSync(join(root, "proj", "sub"), { recursive: true });
    writeFileSync(join(root, "proj", "a.jsonl"), `${claude("a", 1000, { input_tokens: 1, output_tokens: 2 })}\n`);
    writeFileSync(join(root, "proj", "sub", "b.jsonl"), `${claude("b", 1000, { input_tokens: 3, output_tokens: 4 })}\n`);
    writeFileSync(join(root, "proj", "ignorado.txt"), "x");
    const first = await scanUsageLogs("claude", now - 3_600_000, root);
    expect(first).toEqual([expect.objectContaining({ input: 4, output: 6, responses: 2 })]);
    writeFileSync(join(root, "proj", "a.jsonl"), `${claude("a", 1000, { input_tokens: 1, output_tokens: 2 })}\n${claude("c", 500, { input_tokens: 10, output_tokens: 20 })}\n`);
    expect(await scanUsageLogs("claude", now - 3_600_000, root)).toEqual([expect.objectContaining({ input: 14, output: 26, responses: 3 })]);
  });

  it("pasta que não existe é só zero", async () => {
    expect(await scanUsageLogs("codex", 0, join(tmp(), "nada"))).toEqual([]);
  });
});

describe("leitura incremental", () => {
  const since = now - 3_600_000;
  const u = (n: number) => ({ input_tokens: n, output_tokens: n });
  /** O mesmo período lido do zero, sem nada guardado. */
  const fullScan = async (source: "claude" | "codex", root: string) => {
    resetUsageLogCache();
    return scanUsageLogs(source, since, root);
  };

  it("lê só o que foi acrescentado e mantém a contagem única entre leituras", async () => {
    const root = tmp();
    const file = join(root, "s.jsonl");
    writeFileSync(file, `${claude("a", 3000, u(1))}\n${claude("b", 3000, u(2))}\n`);
    expect(await scanUsageLogs("claude", since, root)).toEqual([expect.objectContaining({ input: 3, output: 3, responses: 2 })]);
    // Outro bloco da resposta "b" (já contada) e uma resposta nova
    appendFileSync(file, `${claude("b", 2000, u(2))}\n${claude("c", 1000, u(10))}\n`);
    const second = await scanUsageLogs("claude", since, root);
    expect(second).toEqual([expect.objectContaining({ input: 13, output: 13, responses: 3 })]);
    expect(await fullScan("claude", root)).toEqual(second);
  });

  it("completa na próxima leitura a última linha que ainda estava sendo escrita", async () => {
    const root = tmp();
    const file = join(root, "s.jsonl");
    const line = claude("b", 1000, u(5));
    const cut = Math.floor(line.length / 2);
    writeFileSync(file, `${claude("a", 2000, u(1))}\n${line.slice(0, cut)}`);
    expect(await scanUsageLogs("claude", since, root)).toEqual([expect.objectContaining({ input: 1, responses: 1 })]);
    appendFileSync(file, `${line.slice(cut)}\n`);
    const second = await scanUsageLogs("claude", since, root);
    expect(second).toEqual([expect.objectContaining({ input: 6, responses: 2 })]);
    expect(await fullScan("claude", root)).toEqual(second);
  });

  it("uma última linha inteira sem quebra conta uma vez só, mesmo quando a quebra chega depois", async () => {
    const root = tmp();
    const file = join(root, "s.jsonl");
    writeFileSync(file, claude("a", 2000, u(1)));
    expect(await scanUsageLogs("claude", since, root)).toEqual([expect.objectContaining({ input: 1, responses: 1 })]);
    appendFileSync(file, `\n${claude("b", 1000, u(2))}\n`);
    expect(await scanUsageLogs("claude", since, root)).toEqual([expect.objectContaining({ input: 3, responses: 2 })]);
  });

  it("arquivo que encolheu (reescrito) é lido de novo do zero", async () => {
    const root = tmp();
    const file = join(root, "s.jsonl");
    writeFileSync(file, `${claude("a", 2000, u(100))}\n${claude("b", 2000, u(100))}\n`);
    expect(await scanUsageLogs("claude", since, root)).toEqual([expect.objectContaining({ input: 200, responses: 2 })]);
    writeFileSync(file, `${claude("a", 2000, u(7))}\n`);
    const second = await scanUsageLogs("claude", since, root);
    expect(second).toEqual([expect.objectContaining({ input: 7, responses: 1 })]);
    expect(await fullScan("claude", root)).toEqual(second);
  });

  it("no Codex, guarda o modelo e o total da sessão entre leituras", async () => {
    const root = tmp();
    const file = join(root, "rollout.jsonl");
    const last = { input_tokens: 100, cached_input_tokens: 40, output_tokens: 5 };
    writeFileSync(file, `${JSON.stringify({ timestamp: iso(3000), type: "turn_context", payload: { model: "gpt-6-luna" } })}\n${codexTokens(2500, 105, last)}\n`);
    expect(await scanUsageLogs("codex", since, root)).toEqual([expect.objectContaining({ model: "gpt-6-luna", input: 60, responses: 1 })]);
    // Repetido (o total não andou) e um novo
    appendFileSync(file, `${codexTokens(2000, 105, last)}\n${codexTokens(1000, 210, last)}\n`);
    const second = await scanUsageLogs("codex", since, root);
    expect(second).toEqual([expect.objectContaining({ model: "gpt-6-luna", input: 120, output: 10, cacheRead: 80, responses: 2 })]);
    expect(await fullScan("codex", root)).toEqual(second);
  });

  it("dá o mesmo total que ler tudo do zero depois de várias rodadas", async () => {
    const root = tmp();
    mkdirSync(join(root, "p"));
    const a = join(root, "p", "a.jsonl");
    const b = join(root, "b.jsonl");
    writeFileSync(a, "");
    writeFileSync(b, `${claude("x", 5000, u(3), "claude-sonnet-5")}\n`);
    for (let i = 0; i < 5; i++) {
      // Dois blocos da mesma resposta, às vezes em leituras diferentes
      appendFileSync(a, `${claude(`a${i}`, 4000 - i, { ...u(i + 1), cache_read_input_tokens: 10 })}\n`);
      await scanUsageLogs("claude", since, root);
      appendFileSync(a, `${claude(`a${i}`, 4000 - i, u(i + 1))}\n`);
      if (i % 2) appendFileSync(b, `${claude(`b${i}`, 3000, u(2), "claude-sonnet-5")}\n{"type":"user"}\n`);
      await scanUsageLogs("claude", since, root);
    }
    const incremental = await scanUsageLogs("claude", since, root);
    const sort = (xs: Awaited<ReturnType<typeof scanUsageLogs>>) => [...xs].sort((x, y) => x.model.localeCompare(y.model));
    expect(sort(await fullScan("claude", root))).toEqual(sort(incremental));
    expect(sort(incremental)).toEqual([
      expect.objectContaining({ model: "claude-opus-5-5", input: 15, cacheRead: 50, responses: 5 }),
      expect.objectContaining({ model: "claude-sonnet-5", input: 7, responses: 3 }),
    ]);
  });

  it("pedidos ao mesmo tempo esperam a mesma varredura", async () => {
    const root = tmp();
    writeFileSync(join(root, "s.jsonl"), `${claude("a", 1000, u(1))}\n`);
    const p1 = scanUsageLogs("claude", since, root);
    const p2 = scanUsageLogs("claude", since + 1000, root);
    expect(p2).toBe(p1);
    expect(await p1).toEqual([expect.objectContaining({ input: 1, responses: 1 })]);
  });

  it("readLinesFrom só entrega linhas com o trecho pedido e para no fim da última linha completa", async () => {
    const file = join(tmp(), "x.jsonl");
    const content = '{"usage":1}\r\n{"outro":2}\n{"usage":3';
    writeFileSync(file, content);
    const got: string[] = [];
    const end = await readLinesFrom(file, 0, Buffer.byteLength(content), ['"usage"'], (l) => got.push(l));
    expect(got).toEqual(['{"usage":1}']);
    expect(end).toBe(Buffer.byteLength('{"usage":1}\r\n{"outro":2}\n'));
  });
});
