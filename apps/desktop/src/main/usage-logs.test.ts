import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readClaudeLine, readCodexLine, scanUsageLogs, Tally } from "./usage-logs";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "malha-usage-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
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
