import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import { FREE_LIMITS, generateLicenseKeys, signLicense, type LicensePayload } from "@malha/license";
import { Account, resolveAccountConfig } from "./account";
import type { SecretCodec } from "./settings";

const keys = generateLicenseKeys();
const NOW = Date.UTC(2026, 9, 29, 12);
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

const proLimits = { maxCloudGraphs: 100, maxParallelBranches: 16, maxNodesPerGraph: 200 };
const licenseFor = (email: string, over: Partial<LicensePayload> = {}, key = keys.privateKeyPem) =>
  signLicense(
    { v: 1, sub: "u1", email, plan: "pro", planName: "Pro", limits: proLimits, iat: NOW / 1000, exp: NOW / 1000 + 7 * 86_400, ...over },
    key,
  );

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

const make = (fetchFn: typeof fetch, over: { publicKey?: string } = {}) =>
  new Account({ dir, codec, config: { apiUrl: API, publicKey: over.publicKey ?? keys.publicKey }, fetchFn, now: () => NOW });

const loginOk = (email = "ana@x.co", licenseOver: Partial<LicensePayload> = {}) => ({
  "POST /v1/auth/login": () => ({ json: { token: "tok-" + "a".repeat(40), user: { email } } }),
  "GET /v1/license": () => ({ json: { license: licenseFor(email, licenseOver) } }),
});

describe("resolveAccountConfig", () => {
  const build = { apiUrl: "https://api.malha.example", publicKey: "CHAVE" };
  it("sem nada configurado: app local, sem aviso", () => {
    expect(resolveAccountConfig({ build: {}, runtime: {}, packaged: true })).toEqual({ config: null });
  });
  it("app instalado só obedece ao build, nunca a variáveis de ambiente", () => {
    const r = resolveAccountConfig({ build, runtime: { apiUrl: "https://atacante.example", publicKey: "OUTRA" }, packaged: true });
    expect(r.config).toEqual({ apiUrl: "https://api.malha.example", publicKey: "CHAVE" });
    expect(resolveAccountConfig({ build: {}, runtime: { apiUrl: "https://atacante.example", publicKey: "K" }, packaged: true }).config).toBeNull();
  });
  it("em desenvolvimento, o ambiente tem prioridade (servidor local)", () => {
    const r = resolveAccountConfig({ build: {}, runtime: { apiUrl: "http://127.0.0.1:8787", publicKey: "K" }, packaged: false });
    expect(r.config).toEqual({ apiUrl: "http://127.0.0.1:8787", publicKey: "K" });
  });
  it("configuração pela metade ou insegura é recusada com o motivo", () => {
    expect(resolveAccountConfig({ build: { apiUrl: "https://x.co" }, runtime: {}, packaged: true }).problem).toMatch(/incompleto/);
    expect(resolveAccountConfig({ build: { apiUrl: "http://servidor.com", publicKey: "K" }, runtime: {}, packaged: true }).problem).toMatch(/https/);
    expect(resolveAccountConfig({ build: { publicKey: "K" }, runtime: {}, packaged: true }).problem).toMatch(/incompleto/);
  });
});

describe("Account sem servidor", () => {
  it("não configurado: sem limites e nada de conta", async () => {
    const a = new Account({ dir, codec, config: null });
    expect(a.status().configured).toBe(false);
    expect(a.limits()).toBeNull();
    expect((await a.login("a@b.co", "x")).ok).toBe(false);
    expect(await a.remoteTemplates()).toEqual([]);
    expect(await a.cloudList()).toMatchObject({ ok: false, code: "other" });
  });
});

describe("login e licença", () => {
  it("entra, baixa a licença assinada e passa a valer o plano", async () => {
    const srv = fakeServer(loginOk());
    const a = make(srv.fetchFn);
    expect(a.limits()).toEqual(FREE_LIMITS); // configurado e sem conta: gratuito
    const res = await a.login("ana@x.co", "senha-longa-123");
    expect(res.ok).toBe(true);
    const s = a.status();
    expect(s).toMatchObject({ configured: true, signedIn: true, email: "ana@x.co", plan: { id: "pro", name: "Pro" }, license: "valid", server: "api.malha.example" });
    expect(s.limits).toEqual(proLimits);
    expect(s.licenseExpiresAt).toBe(new Date(NOW + 7 * 86_400_000).toISOString());
  });

  it("o token fica cifrado em disco e a licença é guardada; a senha nunca", async () => {
    const a = make(fakeServer(loginOk()).fetchFn);
    await a.login("ana@x.co", "senha-longa-123");
    const session = readFileSync(join(dir, "account.bin"), "utf8");
    expect(session.startsWith("ENC:")).toBe(true);
    expect(existsSync(join(dir, "license.txt"))).toBe(true);
    for (const f of ["account.bin", "license.txt"]) expect(readFileSync(join(dir, f), "utf8")).not.toContain("senha-longa-123");
  });

  it("um novo Account (app reaberto) continua logado e valendo offline", async () => {
    await make(fakeServer(loginOk()).fetchFn).login("ana@x.co", "senha-longa-123");
    const offline = fakeServer({}); // qualquer chamada seria 404
    const again = make(offline.fetchFn);
    expect(again.status()).toMatchObject({ signedIn: true, plan: { id: "pro" }, license: "valid" });
    expect(offline.calls).toEqual([]);
  });

  it("licença vencida: continua logado, mas valem os limites gratuitos", async () => {
    await make(fakeServer(loginOk()).fetchFn).login("ana@x.co", "senha-longa-123");
    const later = new Account({ dir, codec, config: { apiUrl: API, publicKey: keys.publicKey }, fetchFn: fakeServer({}).fetchFn, now: () => NOW + 8 * 86_400_000 });
    expect(later.status()).toMatchObject({ signedIn: true, license: "expired", plan: { id: "free" } });
    expect(later.limits()).toEqual(FREE_LIMITS);
  });

  it("licença adulterada em disco: assinatura não confere, valem os limites gratuitos", async () => {
    await make(fakeServer(loginOk()).fetchFn).login("ana@x.co", "senha-longa-123");
    const forged = licenseFor("ana@x.co", { limits: { maxCloudGraphs: 1e9, maxParallelBranches: 1e9, maxNodesPerGraph: 1e9 } }, generateLicenseKeys().privateKeyPem);
    writeFileSync(join(dir, "license.txt"), forged);
    const a = make(fakeServer({}).fetchFn);
    expect(a.status()).toMatchObject({ license: "invalid", plan: { id: "free" } });
    expect(a.limits()).toEqual(FREE_LIMITS);
  });

  it("licença de OUTRA conta copiada para cá não vale", async () => {
    await make(fakeServer(loginOk()).fetchFn).login("ana@x.co", "senha-longa-123");
    writeFileSync(join(dir, "license.txt"), licenseFor("outra@x.co"));
    expect(make(fakeServer({}).fetchFn).status()).toMatchObject({ license: "invalid", plan: { id: "free" } });
  });

  it("servidor que devolve licença com outra chave (build errado) é recusado com explicação", async () => {
    const srv = fakeServer({ ...loginOk(), "GET /v1/license": () => ({ json: { license: licenseFor("ana@x.co", {}, generateLicenseKeys().privateKeyPem) } }) });
    const res = await make(srv.fetchFn).login("ana@x.co", "senha-longa-123");
    // entrou, mas sem licença válida: plano gratuito
    expect(res.ok && res.status).toMatchObject({ signedIn: true, license: "none", plan: { id: "free" } });
    const refresh = await make(srv.fetchFn).refreshLicense();
    expect(refresh).toMatchObject({ ok: false });
    expect(!refresh.ok && refresh.message).toMatch(/assinatura/);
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
    const res = await make(down).login("ana@x.co", "senha-longa-123");
    expect(res).toEqual({ ok: false, message: expect.stringMatching(/falar com o servidor/) });
  });

  it("logout apaga sessão e licença e avisa o servidor", async () => {
    const srv = fakeServer({ ...loginOk(), "POST /v1/auth/logout": () => ({ status: 204 }) });
    const a = make(srv.fetchFn);
    await a.login("ana@x.co", "senha-longa-123");
    const s = await a.logout();
    expect(s).toMatchObject({ signedIn: false, license: "none", plan: { id: "free" } });
    expect(existsSync(join(dir, "account.bin"))).toBe(false);
    expect(existsSync(join(dir, "license.txt"))).toBe(false);
    expect(srv.calls.some((c) => c.path === "/v1/auth/logout" && c.headers.get("authorization")?.startsWith("Bearer tok-"))).toBe(true);
  });

  it("sem cofre do sistema, o token não vai para o disco", async () => {
    const noVault: SecretCodec = { ...codec, isAvailable: () => false };
    const a = new Account({ dir, codec: noVault, config: { apiUrl: API, publicKey: keys.publicKey }, fetchFn: fakeServer(loginOk()).fetchFn, now: () => NOW });
    await a.login("ana@x.co", "senha-longa-123");
    expect(a.status().signedIn).toBe(true);
    expect(existsSync(join(dir, "account.bin"))).toBe(false);
  });

  it("notifica a interface quando a licença é renovada", async () => {
    const seen: string[] = [];
    const srv = fakeServer(loginOk());
    const a = new Account({ dir, codec, config: { apiUrl: API, publicKey: keys.publicKey }, fetchFn: srv.fetchFn, now: () => NOW, onChange: (s) => seen.push(s.plan?.id ?? "-") });
    await a.login("ana@x.co", "senha-longa-123");
    expect(seen).toEqual(["pro"]);
  });
});

describe("nuvem", () => {
  const graph = { version: 1, id: "g", name: "G", entry: "a", nodes: [{ id: "a", type: "end" }], edges: [] };
  const session = loginOk();

  async function signedIn(extra: Parameters<typeof fakeServer>[0]) {
    const srv = fakeServer({ ...session, ...extra });
    const a = make(srv.fetchFn);
    await a.login("ana@x.co", "senha-longa-123");
    return { a, srv };
  }

  it("exige login", async () => {
    expect(await make(fakeServer({}).fetchFn).cloudList()).toMatchObject({ ok: false, code: "auth" });
  });

  it("lista, abre (validando) e cria", async () => {
    const { a, srv } = await signedIn({
      "GET /v1/graphs": () => ({ json: { graphs: [{ id: "i1", name: "G", version: 2, updatedAt: "x" }], quota: { used: 1, max: 100 } } }),
      "GET /v1/graphs/i1": () => ({ json: { id: "i1", version: 2, graph } }),
      "GET /v1/graphs/ruim": () => ({ json: { id: "ruim", version: 1, graph: { nao: "e pipeline" } } }),
      "POST /v1/graphs": () => ({ status: 201, json: { id: "novo", version: 1 } }),
    });
    expect(await a.cloudList()).toMatchObject({ ok: true, quota: { used: 1, max: 100 } });
    expect(await a.cloudOpen("i1")).toMatchObject({ ok: true, id: "i1", version: 2 });
    expect(await a.cloudOpen("ruim")).toMatchObject({ ok: false, code: "invalid" });
    expect(await a.cloudSave({ graph })).toEqual({ ok: true, id: "novo", version: 1 });
    expect(srv.calls.find((c) => c.method === "POST" && c.path === "/v1/graphs")?.headers.get("authorization")).toMatch(/^Bearer tok-/);
  });

  it("atualiza com If-Match; conflito volta com a versão atual; 'gravar por cima' tenta de novo com ela", async () => {
    let current = 5;
    const { a, srv } = await signedIn({
      "PUT /v1/graphs/i1": ({ headers }) => {
        const sent = Number(headers.get("if-match")?.replace(/"/g, ""));
        if (sent !== current) return { status: 409, json: { error: { code: "conflict", message: "mudou", currentVersion: current } } };
        current += 1;
        return { json: { id: "i1", version: current } };
      },
    });
    expect(await a.cloudSave({ id: "i1", version: 4, graph })).toEqual({ ok: false, code: "conflict", message: "mudou", currentVersion: 5 });
    expect(await a.cloudSave({ id: "i1", version: 4, graph, overwrite: true })).toEqual({ ok: true, id: "i1", version: 6 });
    expect(await a.cloudSave({ id: "i1", version: 6, graph })).toEqual({ ok: true, id: "i1", version: 7 });
    expect(srv.calls.filter((c) => c.method === "PUT").map((c) => c.headers.get("if-match"))).toEqual(['"4"', '"4"', '"5"', '"6"']);
  });

  it("limite do plano e pipeline inválido viram códigos claros", async () => {
    const { a } = await signedIn({
      "POST /v1/graphs": ({ body }) =>
        body.graph.name === "cheio"
          ? { status: 403, json: { error: { code: "plan_limit", message: "O plano Gratuito guarda até 3 pipeline(s) na nuvem." } } }
          : { status: 422, json: { error: { code: "invalid_graph", message: "Pipeline inválido.", issues: ["entry: nó inexistente"] } } },
    });
    const full = await a.cloudSave({ graph: { ...graph, name: "cheio" } });
    expect(full).toMatchObject({ ok: false, code: "plan_limit" });
    expect(!full.ok && full.message).toMatch(/mudar de plano/);
    const bad = await a.cloudSave({ graph: { ...graph, name: "ruim" } });
    expect(bad).toMatchObject({ ok: false, code: "invalid" });
    expect(!bad.ok && bad.message).toMatch(/nó inexistente/);
  });

  it("sessão que o servidor não reconhece mais: derruba o login local e avisa", async () => {
    const changes: boolean[] = [];
    const srv = fakeServer({ ...session, "GET /v1/graphs": () => ({ status: 401, json: { error: { code: "unauthorized", message: "Entre na sua conta para continuar." } } }) });
    const a = new Account({ dir, codec, config: { apiUrl: API, publicKey: keys.publicKey }, fetchFn: srv.fetchFn, now: () => NOW, onChange: (s) => changes.push(s.signedIn) });
    await a.login("ana@x.co", "senha-longa-123");
    expect(await a.cloudList()).toMatchObject({ ok: false, code: "auth", message: expect.stringMatching(/expirou/) });
    expect(a.status().signedIn).toBe(false);
    expect(changes.at(-1)).toBe(false);
  });

  it("apagar", async () => {
    const { a } = await signedIn({ "DELETE /v1/graphs/i1": () => ({ status: 204 }), "DELETE /v1/graphs/x": () => ({ status: 404, json: { error: { code: "not_found", message: "Pipeline não encontrado." } } }) });
    expect(await a.cloudRemove("i1")).toEqual({ ok: true });
    expect(await a.cloudRemove("x")).toMatchObject({ ok: false, code: "not_found" });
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
