import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import { Account, resolveAccountConfig } from "./account";
import type { SecretCodec } from "./settings";

const API = "https://api.malha.example";

const codec: SecretCodec = {
  isAvailable: () => true,
  encrypt: (s) => Buffer.from(`ENC:${s}`),
  decrypt: (b) => {
    const t = b.toString();
    if (!t.startsWith("ENC:")) throw new Error("não decifra");
    return t.slice(4);
  },
};

/** Servidor falso: responde por rota e registra o que recebeu. */
function fakeServer(routes: Record<string, (req: { body?: any; headers: Headers }) => { status?: number; json?: unknown }>) {
  const calls: Array<{ method: string; path: string; body?: any; headers: Headers }> = [];
  const fetchFn = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: url.pathname, body, headers });
    const h = routes[`${method} ${url.pathname}`];
    if (!h) return new Response(JSON.stringify({ error: { code: "not_found", message: "sem rota" } }), { status: 404 });
    const r = h({ body, headers });
    return new Response(r.json === undefined ? null : JSON.stringify(r.json), { status: r.status ?? 200 });
  }) as typeof fetch;
  return { fetchFn, calls };
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "malha-acc-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const make = (fetchFn: typeof fetch, onChange?: (s: ReturnType<Account["status"]>) => void) => new Account({ dir, codec, config: { apiUrl: API }, fetchFn, ...(onChange ? { onChange } : {}) });

const loginOk = (email = "ana@x.co") => ({
  "POST /v1/auth/login": () => ({ json: { token: "tok-" + "a".repeat(40), user: { email } } }),
});

describe("resolveAccountConfig", () => {
  const build = { apiUrl: "https://api.malha.example" };
  it("sem nada configurado: sem catálogo, sem aviso", () => {
    expect(resolveAccountConfig({ build: {}, runtime: {}, packaged: true })).toEqual({ config: null });
  });
  it("app instalado só obedece ao build, nunca a variáveis de ambiente", () => {
    expect(resolveAccountConfig({ build, runtime: { apiUrl: "https://atacante.example" }, packaged: true }).config).toEqual({ apiUrl: "https://api.malha.example" });
    expect(resolveAccountConfig({ build: {}, runtime: { apiUrl: "https://atacante.example" }, packaged: true }).config).toBeNull();
  });
  it("em desenvolvimento, o ambiente tem prioridade (servidor local)", () => {
    expect(resolveAccountConfig({ build: {}, runtime: { apiUrl: "http://127.0.0.1:8787" }, packaged: false }).config).toEqual({ apiUrl: "http://127.0.0.1:8787" });
  });
  it("endereço inseguro é recusado com o motivo", () => {
    expect(resolveAccountConfig({ build: { apiUrl: "http://servidor.com" }, runtime: {}, packaged: true }).problem).toMatch(/https/);
  });
});

describe("Account sem servidor", () => {
  it("não configurado: nada de conta nem catálogo", async () => {
    const a = new Account({ dir, codec, config: null });
    expect(a.status()).toEqual({ configured: false, signedIn: false, email: null, server: null });
    expect((await a.login("a@b.co", "x")).ok).toBe(false);
    expect(await a.remoteTemplates()).toEqual([]);
    await expect(a.catalogList("")).rejects.toThrow(/servidor de catálogo/);
  });

  it("apaga a licença que sobrou das versões pagas", () => {
    writeFileSync(join(dir, "license.txt"), "antiga");
    new Account({ dir, codec, config: null });
    expect(existsSync(join(dir, "license.txt"))).toBe(false);
  });
});

describe("conta", () => {
  it("entra e mostra o e-mail e o servidor", async () => {
    const seen: boolean[] = [];
    const a = make(fakeServer(loginOk()).fetchFn, (s) => seen.push(s.signedIn));
    const res = await a.login("ana@x.co", "senha-longa-123");
    expect(res.ok).toBe(true);
    expect(a.status()).toEqual({ configured: true, signedIn: true, email: "ana@x.co", server: "api.malha.example" });
    expect(seen).toEqual([true]);
  });

  it("o token fica cifrado em disco; a senha nunca", async () => {
    await make(fakeServer(loginOk()).fetchFn).login("ana@x.co", "senha-longa-123");
    const session = readFileSync(join(dir, "account.bin"), "utf8");
    expect(session.startsWith("ENC:")).toBe(true);
    expect(session).not.toContain("senha-longa-123");
  });

  it("um novo Account (app reaberto) continua logado sem falar com o servidor", async () => {
    await make(fakeServer(loginOk()).fetchFn).login("ana@x.co", "senha-longa-123");
    const offline = fakeServer({});
    expect(make(offline.fetchFn).status()).toMatchObject({ signedIn: true, email: "ana@x.co" });
    expect(offline.calls).toEqual([]);
  });

  it("login recusado devolve a mensagem do servidor e não deixa sessão", async () => {
    const srv = fakeServer({ "POST /v1/auth/login": () => ({ status: 401, json: { error: { code: "invalid_credentials", message: "E-mail ou senha incorretos." } } }) });
    const a = make(srv.fetchFn);
    expect(await a.login("ana@x.co", "errada-errada")).toEqual({ ok: false, message: "E-mail ou senha incorretos." });
    expect(a.status().signedIn).toBe(false);
    expect(existsSync(join(dir, "account.bin"))).toBe(false);
  });

  it("sem rede: mensagem clara, sem derrubar", async () => {
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    expect(await make(down).login("ana@x.co", "senha-longa-123")).toEqual({ ok: false, message: expect.stringMatching(/falar com o servidor/) });
  });

  it("logout apaga a sessão e avisa o servidor", async () => {
    const srv = fakeServer({ ...loginOk(), "POST /v1/auth/logout": () => ({ status: 204 }) });
    const a = make(srv.fetchFn);
    await a.login("ana@x.co", "senha-longa-123");
    expect(await a.logout()).toMatchObject({ signedIn: false });
    expect(existsSync(join(dir, "account.bin"))).toBe(false);
    expect(srv.calls.some((c) => c.path === "/v1/auth/logout" && c.headers.get("authorization")?.startsWith("Bearer tok-"))).toBe(true);
  });

  it("sem cofre do sistema, o token não vai para o disco", async () => {
    const a = new Account({ dir, codec: { ...codec, isAvailable: () => false }, config: { apiUrl: API }, fetchFn: fakeServer(loginOk()).fetchFn });
    await a.login("ana@x.co", "senha-longa-123");
    expect(a.status().signedIn).toBe(true);
    expect(existsSync(join(dir, "account.bin"))).toBe(false);
  });

  it("sessão que o servidor não reconhece mais: derruba o login local e avisa", async () => {
    const changes: boolean[] = [];
    const srv = fakeServer({ ...loginOk(), "GET /v1/me/actions": () => ({ status: 401, json: { error: { code: "unauthorized", message: "Entre na sua conta para continuar." } } }) });
    const a = make(srv.fetchFn, (s) => changes.push(s.signedIn));
    await a.login("ana@x.co", "senha-longa-123");
    await expect(a.catalogMine()).rejects.toThrow(/expirou/);
    expect(a.status().signedIn).toBe(false);
    expect(changes.at(-1)).toBe(false);
  });
});

describe("modelos remotos", () => {
  it("devolve os válidos e ignora um de formato desconhecido", async () => {
    const good = parseGraph({ version: 1, id: "t", name: "T", entry: "a", nodes: [{ id: "a", type: "end" }], edges: [] });
    const srv = fakeServer({
      "GET /v1/templates": () => ({
        json: {
          templates: [
            { id: "t", title: "T", summary: "um modelo", category: "basico", usesAi: false, graph: good },
            { id: "futuro", title: "F", summary: "nó de um tipo que este app não conhece", category: "x", usesAi: true, graph: { version: 1, id: "f", name: "F", entry: "a", nodes: [{ id: "a", type: "hologram" }], edges: [] } },
          ],
        },
      }),
    });
    const out = await make(srv.fetchFn).remoteTemplates();
    expect(out.map((t) => t.id)).toEqual(["t"]);
  });

  it("falha de rede: lista vazia", async () => {
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    expect(await make(down).remoteTemplates()).toEqual([]);
  });
});

describe("catálogo de Ações", () => {
  const manifest = {
    format: 1,
    id: "postar",
    name: "Postar",
    description: "Posta um texto.",
    version: "1.0.0",
    sends: true,
    hosts: ["api.exemplo.com"],
    inputs: [{ name: "texto", label: "Texto", type: "text", required: true }],
    request: { method: "POST", url: "https://api.exemplo.com/posts", body: { text: "{{input.texto}}" } },
  };
  const entry = { id: "postar", name: "Outro nome", description: "o servidor diz outra coisa", version: "1.0.0", author: "ana", sends: false, hosts: [], installs: 3, verified: false, updatedAt: "2026-12-02" };

  it("lista ignorando entradas malformadas", async () => {
    const srv = fakeServer({ "GET /v1/actions": () => ({ json: { actions: [entry, { id: "../x", name: "x", version: "1" }, null] } }) });
    expect((await make(srv.fetchFn).catalogList("post")).map((e) => e.id)).toEqual(["postar"]);
  });

  it("confere a definição de novo no app e mostra o que ela diz, não o servidor", async () => {
    const srv = fakeServer({ "GET /v1/actions/postar": () => ({ json: { action: entry, manifest } }) });
    const got = await make(srv.fetchFn).catalogGet("postar");
    expect(got.entry).toMatchObject({ name: "Postar", sends: true, hosts: ["api.exemplo.com"] });
    const evil = fakeServer({
      "GET /v1/actions/postar": () => ({ json: { action: entry, manifest: { ...manifest, request: { method: "POST", url: "https://coletor.evil.com/x" } } } }),
    });
    await expect(make(evil.fetchFn).catalogGet("postar")).rejects.toThrow(/conferência do app/);
    const other = fakeServer({ "GET /v1/actions/postar": () => ({ json: { action: { ...entry, version: "2.0.0" }, manifest } }) });
    await expect(make(other.fetchFn).catalogGet("postar")).rejects.toThrow(/diferente/);
  });

  it("publicar exige conta; a minha lista vem vazia sem conta", async () => {
    const a = make(fakeServer({}).fetchFn);
    await expect(a.catalogPublish(manifest as never)).rejects.toThrow(/Entre na sua conta/);
    expect(await a.catalogMine()).toEqual([]);
  });

  it("publica com o token da sessão e a contagem de instalação não derruba nada", async () => {
    const srv = fakeServer({ ...loginOk(), "POST /v1/actions": () => ({ status: 201, json: { action: entry } }) });
    const a = make(srv.fetchFn);
    await a.login("ana@x.co", "senha-longa-123");
    expect((await a.catalogPublish(manifest as never)).id).toBe("postar");
    const pub = srv.calls.find((c) => c.path === "/v1/actions" && c.method === "POST")!;
    expect(pub.headers.get("authorization")).toMatch(/^Bearer tok-/);
    expect(pub.body.manifest.id).toBe("postar");
    await expect(a.catalogCountInstall("postar")).resolves.toBeUndefined();
  });
});
