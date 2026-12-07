import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkCompat, parseModelList, validateBaseUrl } from "../shared/providers";
import { listCompatModels, testCompat, type CompatFetch } from "./compat";
import { Settings, type SecretCodec } from "./settings";

const codec: SecretCodec = { isAvailable: () => true, encrypt: (s) => Buffer.from(`ENC:${s}`), decrypt: (b) => b.toString().slice(4) };

function fakeFetch(respond: (url: string, init: { headers: Record<string, string>; body?: string }) => { status: number; body: unknown }) {
  const calls: Array<{ url: string; headers: Record<string, string>; body?: string }> = [];
  const f: CompatFetch = async (url, init) => {
    calls.push({ url, headers: init.headers, ...(init.body ? { body: init.body } : {}) });
    const r = respond(url, init);
    return { status: r.status, json: async () => r.body, text: async () => JSON.stringify(r.body) };
  };
  return { f, calls };
}

describe("endereço e modelo", () => {
  it("https, ou http só neste computador; sem senha, sem /v1", () => {
    expect(validateBaseUrl("https://gw.exemplo.com/")).toEqual({ ok: true, url: "https://gw.exemplo.com" });
    expect(validateBaseUrl("http://localhost:11434").ok).toBe(true);
    expect(validateBaseUrl("http://192.168.0.5:4000").ok).toBe(false);
    expect(validateBaseUrl("https://u:p@gw.exemplo.com").ok).toBe(false);
    expect(validateBaseUrl("https://gw.exemplo.com/v1").ok).toBe(false);
    expect(validateBaseUrl("ftp://x").ok).toBe(false);
  });

  it("provedor conhecido usa o endereço dele, não o que vier da tela", () => {
    expect(checkCompat({ id: "openrouter", baseUrl: "https://evil.exemplo.com", model: "openai/gpt-5" }).baseUrl).toBe("https://openrouter.ai/api");
    expect(checkCompat({ id: "custom", baseUrl: "https://gw.exemplo.com", model: "x" }).baseUrl).toBe("https://gw.exemplo.com");
    expect(() => checkCompat({ id: "custom", model: "x" })).toThrow(/endereço/);
    expect(() => checkCompat({ id: "deepseek", model: "nome com espaço" })).toThrow(/modelo/);
  });

  it("lê a lista nos dois formatos e ignora lixo", () => {
    expect(parseModelList({ data: [{ id: "b" }, { id: "a" }, { id: "a" }, { id: "x y" }, 3] }, "openai")).toEqual(["a", "b"]);
    expect(parseModelList({ models: [{ name: "qwen3-coder:30b" }] }, "ollama")).toEqual(["qwen3-coder:30b"]);
    expect(parseModelList("nada", "openai")).toEqual([]);
  });
});

describe("lista e teste", () => {
  it("lista do OpenRouter sem mandar a chave; do DeepSeek com a chave, no mesmo servidor", async () => {
    const { f, calls } = fakeFetch(() => ({ status: 200, body: { data: [{ id: "m1" }] } }));
    expect(await listCompatModels({ id: "openrouter", baseUrl: "https://openrouter.ai/api" }, "k-secreta", f)).toEqual(["m1"]);
    expect(calls[0]!.headers["authorization"]).toBeUndefined();
    await listCompatModels({ id: "deepseek", baseUrl: "https://api.deepseek.com/anthropic" }, "k-secreta", f);
    expect(calls[1]).toMatchObject({ url: "https://api.deepseek.com/models", headers: { authorization: "Bearer k-secreta" } });
  });

  it("teste: 1 token, e o erro nunca mostra a chave", async () => {
    const ok = fakeFetch(() => ({ status: 200, body: {} }));
    const c = { id: "openrouter" as const, baseUrl: "https://openrouter.ai/api", model: "openai/gpt-5" };
    expect(await testCompat(c, "k-secreta-123", ok.f)).toEqual({ ok: true });
    expect(ok.calls[0]!.url).toBe("https://openrouter.ai/api/v1/messages");
    expect(JSON.parse(ok.calls[0]!.body!)).toMatchObject({ model: "openai/gpt-5", max_tokens: 1 });

    const bad = fakeFetch(() => ({ status: 401, body: { error: { message: "chave k-secreta-123 inválida" } } }));
    const r = await testCompat(c, "k-secreta-123", bad.f);
    expect(r).toEqual({ ok: false, reason: "o provedor recusou a chave: chave ••• inválida" });
    expect(await testCompat(c, undefined, bad.f)).toEqual({ ok: false, reason: "nenhuma chave guardada" });
  });
});

describe("configurações", () => {
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "malha-compat-"))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const make = () => new Settings(dir, codec, { packaged: true, allowClaudeCode: false });

  it("o app instalado oferece outro provedor; a chave fica cifrada e por provedor", () => {
    const s = make();
    expect(s.get().availableProviders).toEqual(["api", "compat"]);
    expect(() => s.update({ provider: "compat" })).toThrow(/escolha o provedor/);
    expect(() => s.setCompatKey("abcdefghij")).toThrow(/escolha o provedor/);
    s.update({ provider: "compat", compat: { id: "openrouter", model: "openai/gpt-5" } });
    const pub = s.setCompatKey("sk-or-v1-segredo-1234");
    expect(pub.compat).toEqual({ id: "openrouter", baseUrl: "https://openrouter.ai/api", model: "openai/gpt-5", hasKey: true, keyHint: "…1234" });
    expect(readFileSync(join(dir, "compat-openrouter.bin"), "utf8")).toBe("ENC:sk-or-v1-segredo-1234");
    expect(JSON.stringify(pub)).not.toContain("segredo");
    // outro provedor: sem chave ainda; voltar ao primeiro traz a dele
    s.update({ compat: { id: "deepseek", model: "deepseek-v4-pro" } });
    expect(s.get().compat?.hasKey).toBe(false);
    s.update({ compat: { id: "openrouter", model: "openai/gpt-5" } });
    expect(s.compat()?.key).toBe("sk-or-v1-segredo-1234");
    // e sobrevive a abrir de novo
    expect(make().get()).toMatchObject({ provider: "compat", compat: { id: "openrouter", hasKey: true } });
    expect(readdirSync(dir).filter((f) => f.endsWith(".bin"))).toEqual(["compat-openrouter.bin"]);
  });

  it("Ollama não precisa de chave", () => {
    const s = make();
    s.update({ provider: "compat", compat: { id: "ollama", baseUrl: "http://localhost:11434", model: "qwen3-coder" } });
    expect(s.get().compat?.hasKey).toBe(true);
    expect(s.compat()?.key).toBe("ollama");
  });
});
