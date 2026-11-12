import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FREE_LIMITS, generateLicenseKeys, verifyLicense } from "@malha/license";
import { TEMPLATES } from "@malha/templates";
import { grant } from "./admin.js";
import { createApp, type AppOptions } from "./app.js";
import { Db } from "./db.js";
import { Plans } from "./plans.js";

const keys = generateLicenseKeys();
const PASS = "uma-senha-bem-longa";

let db: Db;
let server: Server;
let base: string;
let clock: number;
const plans = new Plans();

async function boot(over: Partial<AppOptions> = {}) {
  db = new Db(":memory:");
  clock = Date.UTC(2026, 9, 29, 12);
  const app = createApp({ db, plans, licensePrivateKeyPem: keys.privateKeyPem, now: () => new Date(clock), ...over });
  server = createServer(app.handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeEach(() => boot());
afterEach(async () => {
  await new Promise((r) => server.close(r));
  db.close();
});

interface Call {
  token?: string;
  body?: unknown;
  raw?: string;
  headers?: Record<string, string>;
}
async function api(method: string, path: string, c: Call = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(c.token ? { Authorization: `Bearer ${c.token}` } : {}), ...(c.body !== undefined || c.raw ? { "Content-Type": "application/json" } : {}), ...c.headers },
    body: c.raw ?? (c.body === undefined ? undefined : JSON.stringify(c.body)),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, json: text ? (JSON.parse(text) as any) : undefined };
}

async function signup(email = "ana@exemplo.com") {
  const r = await api("POST", "/v1/auth/signup", { body: { email, password: PASS } });
  expect(r.status, JSON.stringify(r.json)).toBe(201);
  return r.json as { token: string; user: { id: string; email: string; plan: string } };
}

const graph = (id = "g1", name = "Meu pipeline", extraNodes = 0) => ({
  version: 1,
  id,
  name,
  entry: "a",
  nodes: [{ id: "a", type: "command", command: "echo oi" }, ...Array.from({ length: extraNodes }, (_, i) => ({ id: `n${i}`, type: "end" })), { id: "fim", type: "end" }],
  edges: [{ id: "e", from: "a", to: "fim" }],
});

describe("contas", () => {
  it("cadastra, devolve token e o usuário no plano gratuito; e-mail é normalizado", async () => {
    const { token, user } = await signup("  Ana@Exemplo.COM ");
    expect(user).toMatchObject({ email: "ana@exemplo.com", plan: "free" });
    const me = await api("GET", "/v1/me", { token });
    expect(me.json.user.email).toBe("ana@exemplo.com");
  });

  it("recusa e-mail repetido, e-mail inválido e senha fraca ou gigante", async () => {
    await signup();
    expect((await api("POST", "/v1/auth/signup", { body: { email: "ANA@exemplo.com", password: PASS } })).json.error.code).toBe("email_taken");
    expect((await api("POST", "/v1/auth/signup", { body: { email: "isso-nao-e-email", password: PASS } })).json.error.code).toBe("invalid_email");
    expect((await api("POST", "/v1/auth/signup", { body: { email: "b@exemplo.com", password: "curta" } })).json.error.code).toBe("weak_password");
    expect((await api("POST", "/v1/auth/signup", { body: { email: "b@exemplo.com", password: "x".repeat(201) } })).json.error.code).toBe("weak_password");
  });

  it("cadastro fechado só deixa entrar quem já tem conta", async () => {
    await afterEachBoot({ signupOpen: false });
    const r = await api("POST", "/v1/auth/signup", { body: { email: "a@exemplo.com", password: PASS } });
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe("signup_closed");
  });

  it("login certo entra; senha errada e e-mail inexistente dão a MESMA resposta", async () => {
    await signup();
    const ok = await api("POST", "/v1/auth/login", { body: { email: "ana@exemplo.com", password: PASS } });
    expect(ok.status).toBe(200);
    const wrong = await api("POST", "/v1/auth/login", { body: { email: "ana@exemplo.com", password: "senha-errada-123" } });
    const ghost = await api("POST", "/v1/auth/login", { body: { email: "ninguem@exemplo.com", password: "senha-errada-123" } });
    expect(wrong.status).toBe(401);
    expect(ghost.status).toBe(401);
    expect(wrong.json).toEqual(ghost.json);
  });

  it("depois de 5 erros seguidos, bloqueia com 429 e Retry-After — até com a senha certa", async () => {
    await signup();
    for (let i = 0; i < 5; i++) expect((await api("POST", "/v1/auth/login", { body: { email: "ana@exemplo.com", password: "errada-errada-1" } })).status).toBe(401);
    const blocked = await api("POST", "/v1/auth/login", { body: { email: "ana@exemplo.com", password: PASS } });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    clock += 16 * 60_000; // a janela passa
    expect((await api("POST", "/v1/auth/login", { body: { email: "ana@exemplo.com", password: PASS } })).status).toBe(200);
  });

  it("logout encerra a sessão; token inventado, ausente ou vencido é 401", async () => {
    const { token } = await signup();
    expect((await api("POST", "/v1/auth/logout", { token })).status).toBe(204);
    expect((await api("GET", "/v1/me", { token })).status).toBe(401);
    expect((await api("GET", "/v1/me")).status).toBe(401);
    expect((await api("GET", "/v1/me", { token: "x".repeat(43) })).status).toBe(401);

    const fresh = await signup("b@exemplo.com");
    clock += 31 * 86_400_000;
    expect((await api("GET", "/v1/me", { token: fresh.token })).status).toBe(401);
  });

  it("JSON inválido e corpo gigante são recusados sem derrubar o servidor", async () => {
    expect((await api("POST", "/v1/auth/login", { raw: "{nao-json" })).json.error.code).toBe("bad_json");
    expect((await api("POST", "/v1/auth/login", { raw: JSON.stringify({ email: "a@b.co", password: "x".repeat(2_000_000) }) })).status).toBe(413);
    expect((await api("GET", "/healthz")).status).toBe(200);
  });
});

async function afterEachBoot(over: Partial<AppOptions>) {
  await new Promise((r) => server.close(r));
  db.close();
  await boot(over);
}

describe("licença", () => {
  it("é assinada, confere com a chave pública e traz os limites do plano gratuito", async () => {
    const { token, user } = await signup();
    const r = await api("GET", "/v1/license", { token });
    const check = verifyLicense(r.json.license, keys.publicKey, clock);
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(check.payload).toMatchObject({ sub: user.id, email: "ana@exemplo.com", plan: "free", limits: FREE_LIMITS });
    expect(check.payload.exp * 1000 - clock).toBe(7 * 86_400_000);
  });

  it("exige login", async () => {
    expect((await api("GET", "/v1/license")).status).toBe(401);
  });

  it("plano pago concedido vale até o vencimento — a licença nunca passa do contrato", async () => {
    const { token } = await signup();
    grant(db, plans, "ana@exemplo.com", "pro", 3, new Date(clock));
    const r = await api("GET", "/v1/license", { token });
    const check = verifyLicense(r.json.license, keys.publicKey, clock);
    expect(check.ok && check.payload.plan).toBe("pro");
    expect(check.ok && check.payload.limits.maxCloudGraphs).toBe(100);
    expect(check.ok && check.payload.exp * 1000 - clock).toBe(3 * 86_400_000); // 3 dias < 7 de validade normal
  });

  it("plano vencido volta a ser gratuito (na conta e na licença)", async () => {
    const { token } = await signup();
    grant(db, plans, "ana@exemplo.com", "pro", 1, new Date(clock));
    clock += 2 * 86_400_000;
    const me = await api("GET", "/v1/me", { token: (await api("POST", "/v1/auth/login", { body: { email: "ana@exemplo.com", password: PASS } })).json.token });
    expect(me.json.user.plan).toBe("free");
    const lic = verifyLicense((await api("GET", "/v1/license", { token })).json.license, keys.publicKey, clock);
    expect(lic.ok && lic.payload.plan).toBe("free");
  });

  it("o cliente não escolhe o próprio plano (parâmetros na requisição são ignorados)", async () => {
    const { token } = await signup();
    const r = await api("GET", "/v1/license?plan=pro", { token, headers: { "X-Plan": "pro" } });
    const check = verifyLicense(r.json.license, keys.publicKey, clock);
    expect(check.ok && check.payload.plan).toBe("free");
  });
});

describe("pipelines na nuvem", () => {
  it("cria, lista, abre, atualiza com If-Match e apaga", async () => {
    const { token } = await signup();
    const created = await api("POST", "/v1/graphs", { token, body: { graph: graph() } });
    expect(created.status).toBe(201);
    const id = created.json.id as string;

    const list = await api("GET", "/v1/graphs", { token });
    expect(list.json.graphs).toMatchObject([{ id, name: "Meu pipeline", version: 1 }]);
    expect(list.json.quota).toEqual({ used: 1, max: FREE_LIMITS.maxCloudGraphs });

    const got = await api("GET", `/v1/graphs/${id}`, { token });
    expect(got.json.graph.name).toBe("Meu pipeline");
    expect(got.headers.get("etag")).toBe('"1"');

    const put = await api("PUT", `/v1/graphs/${id}`, { token, body: { graph: graph("g1", "Renomeado") }, headers: { "If-Match": '"1"' } });
    expect(put.status).toBe(200);
    expect(put.json.version).toBe(2);
    expect((await api("GET", `/v1/graphs/${id}`, { token })).json.graph.name).toBe("Renomeado");

    expect((await api("DELETE", `/v1/graphs/${id}`, { token })).status).toBe(204);
    expect((await api("GET", `/v1/graphs/${id}`, { token })).status).toBe(404);
  });

  it("atualizar exige If-Match; versão velha é 409 com a versão atual (ninguém sobrescreve em silêncio)", async () => {
    const { token } = await signup();
    const id = (await api("POST", "/v1/graphs", { token, body: { graph: graph() } })).json.id as string;
    expect((await api("PUT", `/v1/graphs/${id}`, { token, body: { graph: graph() } })).status).toBe(428);
    expect((await api("PUT", `/v1/graphs/${id}`, { token, body: { graph: graph() }, headers: { "If-Match": "abc" } })).status).toBe(400);

    await api("PUT", `/v1/graphs/${id}`, { token, body: { graph: graph("g1", "da máquina A") }, headers: { "If-Match": "1" } });
    const stale = await api("PUT", `/v1/graphs/${id}`, { token, body: { graph: graph("g1", "da máquina B") }, headers: { "If-Match": "1" } });
    expect(stale.status).toBe(409);
    expect(stale.json.error).toMatchObject({ code: "conflict", currentVersion: 2 });
    expect((await api("GET", `/v1/graphs/${id}`, { token })).json.graph.name).toBe("da máquina A");
  });

  it("uma conta nunca enxerga, altera nem apaga pipeline de outra (sempre 404)", async () => {
    const a = await signup("a@exemplo.com");
    const b = await signup("b@exemplo.com");
    const id = (await api("POST", "/v1/graphs", { token: a.token, body: { graph: graph() } })).json.id as string;

    expect((await api("GET", `/v1/graphs/${id}`, { token: b.token })).status).toBe(404);
    expect((await api("PUT", `/v1/graphs/${id}`, { token: b.token, body: { graph: graph("g1", "invadido") }, headers: { "If-Match": "1" } })).status).toBe(404);
    expect((await api("DELETE", `/v1/graphs/${id}`, { token: b.token })).status).toBe(404);
    expect((await api("GET", "/v1/graphs", { token: b.token })).json.graphs).toEqual([]);
    expect((await api("GET", `/v1/graphs/${id}`, { token: a.token })).json.graph.name).toBe("Meu pipeline");
  });

  it("o plano limita a quantidade de pipelines (gratuito = 3) e liberar espaço permite criar de novo", async () => {
    const { token } = await signup();
    const ids: string[] = [];
    for (let i = 0; i < FREE_LIMITS.maxCloudGraphs; i++) ids.push((await api("POST", "/v1/graphs", { token, body: { graph: graph(`g${i}`) } })).json.id);
    const over = await api("POST", "/v1/graphs", { token, body: { graph: graph("extra") } });
    expect(over.status).toBe(403);
    expect(over.json.error).toMatchObject({ code: "plan_limit", limit: "maxCloudGraphs", max: FREE_LIMITS.maxCloudGraphs });
    await api("DELETE", `/v1/graphs/${ids[0]}`, { token });
    expect((await api("POST", "/v1/graphs", { token, body: { graph: graph("extra") } })).status).toBe(201);
  });

  it("o plano limita os nós por pipeline, também ao atualizar", async () => {
    const { token } = await signup();
    const big = graph("g", "grande", FREE_LIMITS.maxNodesPerGraph);
    const r = await api("POST", "/v1/graphs", { token, body: { graph: big } });
    expect(r.status).toBe(403);
    expect(r.json.error).toMatchObject({ code: "plan_limit", limit: "maxNodesPerGraph" });

    const id = (await api("POST", "/v1/graphs", { token, body: { graph: graph() } })).json.id as string;
    expect((await api("PUT", `/v1/graphs/${id}`, { token, body: { graph: big }, headers: { "If-Match": "1" } })).status).toBe(403);
  });

  it("só guarda pipeline válido, com os motivos", async () => {
    const { token } = await signup();
    const bad = { ...graph(), entry: "inexistente" };
    const r = await api("POST", "/v1/graphs", { token, body: { graph: bad } });
    expect(r.status).toBe(422);
    expect(r.json.error.issues.join(" ")).toMatch(/inexistente/);
    expect((await api("POST", "/v1/graphs", { token, body: { graph: "texto" } })).status).toBe(422);
    expect((await api("POST", "/v1/graphs", { token, body: {} })).status).toBe(422);
  });

  it("ids malformados são 404 e exigem login", async () => {
    const { token } = await signup();
    expect((await api("GET", "/v1/graphs/..%2Fetc", { token })).status).toBe(404);
    expect((await api("GET", "/v1/graphs/1' OR '1'='1", { token })).status).toBe(404);
    expect((await api("GET", "/v1/graphs")).status).toBe(401);
    expect((await api("POST", "/v1/graphs", { body: { graph: graph() } })).status).toBe(401);
  });
});

describe("modelos e rotas gerais", () => {
  it("serve os mesmos modelos que o app embute", async () => {
    const r = await api("GET", "/v1/templates");
    expect(r.status).toBe(200);
    expect(r.json.templates.map((t: { id: string }) => t.id)).toEqual(TEMPLATES.map((t) => t.id));
  });

  it("rota inexistente é 404 em JSON; todas as respostas vão sem cache", async () => {
    const r = await api("GET", "/v1/nada");
    expect(r.status).toBe(404);
    expect(r.json.error.code).toBe("not_found");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
  });
});
