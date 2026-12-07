import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkApiKey } from "./api-key-check";
import { Settings, validateApiKey, type SecretCodec } from "./settings";

const KEY = "sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ-0123456789_abcd";

/** Cifra de mentira (só para o teste): prova que o arquivo não guarda a chave em claro e que decifrar exige o codec. */
const codec = (available = true): SecretCodec => ({
  isAvailable: () => available,
  encrypt: (s) => Buffer.from(`ENC:${Buffer.from(s).reverse().toString("base64")}`),
  decrypt: (b) => {
    const t = b.toString();
    if (!t.startsWith("ENC:")) throw new Error("não decifra");
    return Buffer.from(t.slice(4), "base64").reverse().toString();
  },
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "malha-settings-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const dev = { packaged: false, allowClaudeCode: false };
const installed = { packaged: true, allowClaudeCode: false };
const personal = { packaged: true, allowClaudeCode: true, defaultProvider: "claude-code" as const };

describe("validateApiKey", () => {
  it("aceita uma chave no formato da Anthropic e apara espaços nas pontas", () => {
    expect(validateApiKey(`  ${KEY}\n`)).toEqual({ ok: true, key: KEY });
  });
  it("recusa vazio, espaços no meio, prefixo errado e chave curta", () => {
    for (const bad of ["", "   ", "sk-ant-api03-abc def-0123456789012345", "sk-proj-0123456789012345678901234", "sk-ant-curta"]) {
      expect(validateApiKey(bad).ok, bad).toBe(false);
    }
  });
});

describe("Settings", () => {
  it("padrão: provedor 'api', sem modelo e sem chave", () => {
    expect(new Settings(dir, codec(), dev).get()).toMatchObject({ provider: "api", model: "", hasApiKey: false, apiKeyHint: null, secureStorage: true });
  });

  it("guarda a chave cifrada: nunca em claro em disco, e a interface só vê os 4 últimos caracteres", () => {
    const s = new Settings(dir, codec(), dev);
    const pub = s.setApiKey(`  ${KEY} `);
    expect(pub).toMatchObject({ hasApiKey: true, apiKeyHint: "sk-ant-…abcd" });
    expect(JSON.stringify(pub)).not.toContain(KEY);

    for (const f of readdirSync(dir)) expect(readFileSync(join(dir, f)).toString()).not.toContain(KEY.slice(10, 30));
    expect(s.apiKey()).toBe(KEY);
  });

  it("persiste entre execuções do app", () => {
    new Settings(dir, codec(), dev).setApiKey(KEY);
    new Settings(dir, codec(), dev).update({ model: "sonnet" });
    const again = new Settings(dir, codec(), dev);
    expect(again.apiKey()).toBe(KEY);
    expect(again.get().model).toBe("sonnet");
  });

  it("remover a chave apaga o arquivo e é seguro repetir", () => {
    const s = new Settings(dir, codec(), dev);
    s.setApiKey(KEY);
    expect(s.clearApiKey().hasApiKey).toBe(false);
    expect(readdirSync(dir)).not.toContain("secrets.bin");
    expect(() => s.clearApiKey()).not.toThrow();
  });

  it("não grava a chave se o sistema não tem cofre de segredos (nunca cai para texto puro)", () => {
    const s = new Settings(dir, codec(false), dev);
    expect(s.get().secureStorage).toBe(false);
    expect(() => s.setApiKey(KEY)).toThrow(/armazenamento seguro/);
    expect(readdirSync(dir)).not.toContain("secrets.bin");
  });

  it("rejeita chave inválida com o motivo", () => {
    expect(() => new Settings(dir, codec(), dev).setApiKey("isto-nao-e-uma-chave")).toThrow(/API key inválida: chaves da Anthropic começam/);
  });

  it("segredo que não decifra (outra máquina/usuário) é tratado como sem chave, sem quebrar o app", () => {
    writeFileSync(join(dir, "secrets.bin"), Buffer.from("lixo-nao-cifrado"));
    const s = new Settings(dir, codec(), dev);
    expect(s.apiKey()).toBeUndefined();
    expect(s.get().hasApiKey).toBe(false);
  });

  it("arquivo de configurações corrompido volta ao padrão", () => {
    writeFileSync(join(dir, "settings.json"), "{ isto não é json");
    expect(new Settings(dir, codec(), dev).get()).toMatchObject({ provider: "api", model: "" });
  });

  describe("SonarQube", () => {
    const TOKEN = "squ_0123456789abcdef0123456789abcdef01234567";

    it("padrão: localhost:9000, sem token, sem branches", () => {
      expect(new Settings(dir, codec(), dev).get().sonar).toEqual({ url: "http://localhost:9000", branches: false, queue: true, hasToken: false, tokenHint: null });
    });

    it("guarda o token cifrado, separado da API key, e a interface só vê o começo e o fim", () => {
      const s = new Settings(dir, codec(), dev);
      s.setApiKey(KEY);
      const pub = s.setSonarToken(` ${TOKEN}\n`);
      expect(pub.sonar).toMatchObject({ hasToken: true, tokenHint: "squ_…4567" });
      expect(JSON.stringify(pub)).not.toContain(TOKEN);
      for (const f of readdirSync(dir)) expect(readFileSync(join(dir, f)).toString()).not.toContain(TOKEN.slice(8, 30));
      expect(s.sonarServer()).toEqual({ url: "http://localhost:9000", token: TOKEN, branches: false, queue: true });
      expect(s.clearSonarToken().sonar.hasToken).toBe(false);
      expect(s.apiKey()).toBe(KEY);
    });

    it("endereço e branches persistem; endereço inválido é recusado", () => {
      new Settings(dir, codec(), dev).update({ sonarUrl: " https://sonar.casa.lan/ ", sonarBranches: true });
      expect(new Settings(dir, codec(), dev).get().sonar).toMatchObject({ url: "https://sonar.casa.lan", branches: true });
      // A fila vem ligada e só desliga quando a pessoa escolhe; a escolha fica guardada
      expect(new Settings(dir, codec(), dev).update({ sonarQueue: false }).sonar.queue).toBe(false);
      expect(new Settings(dir, codec(), dev).sonarServer().queue).toBe(false);
      const s = new Settings(dir, codec(), dev);
      expect(() => s.update({ sonarUrl: "ftp://x" })).toThrow(/http/);
      expect(() => s.update({ sonarUrl: "http://admin:senha@localhost:9000" })).toThrow(/token/);
      expect(s.update({ sonarUrl: "" }).sonar.url).toBe("http://localhost:9000");
    });

    it("recusa token vazio, com espaços ou curto, e nunca grava sem cofre", () => {
      const s = new Settings(dir, codec(), dev);
      for (const bad of ["", "squ_ abc def ghi", "curto"]) expect(() => s.setSonarToken(bad), bad).toThrow(/token do SonarQube inválido/);
      expect(() => new Settings(dir, codec(false), dev).setSonarToken(TOKEN)).toThrow(/armazenamento seguro/);
      expect(readdirSync(dir)).not.toContain("sonar-token.bin");
    });
  });

  describe("provedores", () => {
    it("em desenvolvimento os dois estão disponíveis", () => {
      const s = new Settings(dir, codec(), dev);
      expect(s.get().availableProviders).toEqual(["api", "claude-code", "compat"]);
      expect(s.update({ provider: "claude-code" }).provider).toBe("claude-code");
    });

    it("o app instalado só oferece a API key: o login pessoal do `claude` não é um caminho de produto", () => {
      const s = new Settings(dir, codec(), installed);
      expect(s.get().availableProviders).toEqual(["api", "compat"]);
      expect(() => s.update({ provider: "claude-code" })).toThrow(/não está disponível/);
    });

    it("uma preferência 'claude-code' salva antes não vale no app instalado", () => {
      new Settings(dir, codec(), dev).update({ provider: "claude-code" });
      expect(new Settings(dir, codec(), installed).get().provider).toBe("api");
    });

    it("liberação explícita (uso pessoal do desenvolvedor) reabre o provedor", () => {
      const s = new Settings(dir, codec(), { packaged: true, allowClaudeCode: true });
      expect(s.get().availableProviders).toContain("claude-code");
    });
  });
});

describe("checkApiKey", () => {
  const respond = (status: number): typeof fetch => (async () => new Response("{}", { status })) as never;

  it("200 = chave aceita; envia a chave só no cabeçalho x-api-key, sem gastar tokens (GET /v1/models)", async () => {
    let seen: { url: string; init: RequestInit | undefined } | undefined;
    const f = (async (url: string, init?: RequestInit) => ((seen = { url, init }), new Response("{}", { status: 200 }))) as never;
    expect(await checkApiKey(KEY, f, "https://api.exemplo")).toEqual({ ok: true });
    expect(seen!.url).toBe("https://api.exemplo/v1/models?limit=1");
    expect((seen!.init?.headers as Record<string, string>)["x-api-key"]).toBe(KEY);
    expect(seen!.url).not.toContain(KEY);
    expect(seen!.init?.method).toBeUndefined(); // GET
  });

  it("explica 401, 403 e outros erros; 429 conta como chave aceita", async () => {
    expect(await checkApiKey(KEY, respond(401))).toMatchObject({ ok: false, reason: expect.stringContaining("recusou a chave") });
    expect(await checkApiKey(KEY, respond(403))).toMatchObject({ ok: false, reason: expect.stringContaining("permissão") });
    expect(await checkApiKey(KEY, respond(500))).toMatchObject({ ok: false, reason: expect.stringContaining("erro 500") });
    expect(await checkApiKey(KEY, respond(429))).toEqual({ ok: true });
  });

  it("sem rede: mensagem útil, não uma exceção", async () => {
    const f = (async () => {
      throw new TypeError("fetch failed");
    }) as never;
    expect(await checkApiKey(KEY, f)).toMatchObject({ ok: false, reason: expect.stringContaining("sem internet") });
  });
});

describe("build pessoal", () => {
  it("começa no login do claude, oferece os dois provedores e respeita a escolha salva", () => {
    const s = new Settings(dir, codec(), personal);
    expect(s.get()).toMatchObject({ provider: "claude-code", availableProviders: ["api", "claude-code", "compat"] });
    s.update({ provider: "api" });
    expect(new Settings(dir, codec(), personal).get().provider).toBe("api");
  });

  it("o app de produto continua começando na API key", () => {
    expect(new Settings(dir, codec(), installed).get().provider).toBe("api");
  });
});
