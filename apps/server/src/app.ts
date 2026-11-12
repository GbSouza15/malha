import { randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import { Graph } from "@malha/graph-schema";
import { signLicense, type LicensePayload } from "@malha/license";
import { TEMPLATES } from "@malha/templates";
import type { Db, UserRow } from "./db.js";
import { DUMMY_HASH, hashPassword, PASSWORD_MAX, PASSWORD_MIN, sha256, verifyPassword } from "./password.js";
import type { Plans } from "./plans.js";
import { RateLimiter } from "./ratelimit.js";

export interface AppOptions {
  db: Db;
  plans: Plans;
  /** Chave privada (PEM) que assina as licenças. Nunca sai do servidor. */
  licensePrivateKeyPem: string;
  /** false = só quem já tem conta entra (útil para um piloto fechado). */
  signupOpen?: boolean;
  licenseTtlDays?: number;
  sessionTtlDays?: number;
  /** Atrás de um proxy reverso confiável: usa o IP de X-Forwarded-For nos limites de tentativa. */
  trustProxy?: boolean;
  now?: () => Date;
}

const DAY = 86_400_000;
const MAX_BODY = 1_000_000;
const MAX_GRAPH_BYTES = 512_000;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

export function createApp(opts: AppOptions): { handler: RequestListener; sweep(): void } {
  const { db, plans } = opts;
  const now = opts.now ?? (() => new Date());
  const licenseTtl = (opts.licenseTtlDays ?? 7) * DAY;
  const sessionTtl = (opts.sessionTtlDays ?? 30) * DAY;
  const signupOpen = opts.signupOpen ?? true;

  const loginByPair = new RateLimiter(5, 15 * 60_000, () => now().getTime());
  const loginByIp = new RateLimiter(30, 15 * 60_000, () => now().getTime());
  const signupByIp = new RateLimiter(10, 60 * 60_000, () => now().getTime());

  const clientIp = (req: IncomingMessage): string => {
    if (opts.trustProxy) {
      const fwd = String(req.headers["x-forwarded-for"] ?? "").split(",");
      const last = fwd[fwd.length - 1]?.trim();
      if (last) return last;
    }
    return req.socket.remoteAddress ?? "desconhecido";
  };

  const publicUser = (u: UserRow) => {
    const plan = plans.effective(u.plan, u.planExpiresAt, now());
    return { id: u.id, email: u.email, plan: plan.id, planName: plan.name, planExpiresAt: plan.id === u.plan ? u.planExpiresAt : null };
  };

  async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY) throw new HttpError(413, "too_large", "Corpo grande demais.");
      chunks.push(chunk as Buffer);
    }
    if (size === 0) throw new HttpError(400, "bad_json", "O corpo da requisição está vazio.");
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw new HttpError(400, "bad_json", "O corpo não é um JSON válido.");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new HttpError(400, "bad_json", "Esperava um objeto JSON.");
    return parsed as Record<string, unknown>;
  }

  function bearer(req: IncomingMessage): string | null {
    const m = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(String(req.headers["authorization"] ?? ""));
    return m ? m[1]! : null;
  }

  function authenticate(req: IncomingMessage): UserRow {
    const token = bearer(req);
    const user = token ? db.userBySession(sha256(token), now().toISOString()) : undefined;
    if (!user) throw new HttpError(401, "unauthorized", "Entre na sua conta para continuar.");
    return user;
  }

  async function startSession(user: UserRow): Promise<string> {
    const token = randomBytes(32).toString("base64url");
    const t = now().getTime();
    db.createSession(sha256(token), user.id, new Date(t).toISOString(), new Date(t + sessionTtl).toISOString());
    return token;
  }

  function parseCreds(body: Record<string, unknown>): { email: string; password: string } {
    const email = typeof body["email"] === "string" ? body["email"].trim().toLowerCase() : "";
    const password = typeof body["password"] === "string" ? body["password"] : "";
    if (!email || email.length > 254 || !EMAIL_RE.test(email)) throw new HttpError(400, "invalid_email", "Informe um e-mail válido.");
    return { email, password };
  }

  /** Valida o pipeline e devolve o texto a gravar. O servidor só guarda documentos que o próprio app aceitaria abrir. */
  function checkGraph(body: Record<string, unknown>, user: UserRow) {
    const res = Graph.safeParse(body["graph"]);
    if (!res.success) {
      throw new HttpError(422, "invalid_graph", "Pipeline inválido.", { issues: res.error.issues.slice(0, 10).map((i) => `${i.path.join(".") || "graph"}: ${i.message}`) });
    }
    const doc = JSON.stringify(res.data);
    if (Buffer.byteLength(doc) > MAX_GRAPH_BYTES) throw new HttpError(413, "too_large", "O pipeline é grande demais para guardar.");
    const plan = plans.effective(user.plan, user.planExpiresAt, now());
    if (res.data.nodes.length > plan.limits.maxNodesPerGraph) {
      throw new HttpError(403, "plan_limit", `O plano ${plan.name} permite até ${plan.limits.maxNodesPerGraph} nós por pipeline.`, { limit: "maxNodesPerGraph", max: plan.limits.maxNodesPerGraph });
    }
    return { graph: res.data, doc, plan };
  }

  function ifMatch(req: IncomingMessage): number {
    const raw = String(req.headers["if-match"] ?? "").replace(/^W\//, "").replace(/"/g, "").trim();
    if (!raw) throw new HttpError(428, "precondition_required", "Envie If-Match com a versão que você está editando.");
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1) throw new HttpError(400, "bad_if_match", "If-Match precisa ser o número da versão.");
    return n;
  }

  function send(res: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}): void {
    const text = body === undefined ? "" : JSON.stringify(body);
    res.writeHead(status, {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...(body === undefined ? {} : { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(text) }),
      ...headers,
    });
    res.end(text);
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = req.method ?? "GET";
    const seg = path.split("/").filter(Boolean); // ["v1", "graphs", id]

    if (path === "/healthz" && method === "GET") return send(res, 200, { ok: true });
    if (seg[0] !== "v1") throw new HttpError(404, "not_found", "Rota inexistente.");

    // ── contas ──────────────────────────────────────────────────────────
    if (path === "/v1/auth/signup" && method === "POST") {
      if (!signupOpen) throw new HttpError(403, "signup_closed", "Novos cadastros estão fechados no momento.");
      const ip = clientIp(req);
      const wait = signupByIp.retryAfter(ip);
      if (wait) throw new HttpError(429, "rate_limited", "Muitos cadastros deste endereço. Tente mais tarde.", {}, { "Retry-After": String(wait) });
      const { email, password } = parseCreds(await readJson(req));
      if (password.length < PASSWORD_MIN) throw new HttpError(400, "weak_password", `A senha precisa ter ao menos ${PASSWORD_MIN} caracteres.`);
      if (password.length > PASSWORD_MAX) throw new HttpError(400, "weak_password", `A senha pode ter no máximo ${PASSWORD_MAX} caracteres.`);
      signupByIp.record(ip);
      const user = db.createUser({ id: randomUUID(), email, passHash: await hashPassword(password), now: now().toISOString() });
      if (!user) throw new HttpError(409, "email_taken", "Já existe uma conta com este e-mail.");
      return send(res, 201, { token: await startSession(user), user: publicUser(user) });
    }

    if (path === "/v1/auth/login" && method === "POST") {
      const ip = clientIp(req);
      const { email, password } = parseCreds(await readJson(req));
      const pairKey = `${ip}|${email}`;
      const wait = Math.max(loginByPair.retryAfter(pairKey), loginByIp.retryAfter(ip));
      if (wait) throw new HttpError(429, "rate_limited", "Muitas tentativas. Aguarde um pouco antes de tentar de novo.", {}, { "Retry-After": String(wait) });
      const user = db.userByEmail(email);
      // Sem conta, confere contra um hash de mentira: o tempo de resposta não revela se o e-mail existe.
      const ok = await verifyPassword(password.slice(0, PASSWORD_MAX), user?.passHash ?? (await DUMMY_HASH));
      if (!user || !ok) {
        loginByPair.record(pairKey);
        loginByIp.record(ip);
        throw new HttpError(401, "invalid_credentials", "E-mail ou senha incorretos.");
      }
      loginByPair.reset(pairKey);
      return send(res, 200, { token: await startSession(user), user: publicUser(user) });
    }

    if (path === "/v1/auth/logout" && method === "POST") {
      authenticate(req);
      db.deleteSession(sha256(bearer(req)!));
      return send(res, 204);
    }

    if (path === "/v1/me" && method === "GET") return send(res, 200, { user: publicUser(authenticate(req)) });

    // ── licença ─────────────────────────────────────────────────────────
    if (path === "/v1/license" && method === "GET") {
      const user = authenticate(req);
      const plan = plans.effective(user.plan, user.planExpiresAt, now());
      const t = now().getTime();
      // A licença nunca vale além do contrato: um cliente offline não ganha dias de plano pago.
      const planEnd = plan.id !== "free" && user.planExpiresAt ? new Date(user.planExpiresAt).getTime() : Infinity;
      const exp = Math.min(t + licenseTtl, planEnd);
      const payload: LicensePayload = {
        v: 1,
        sub: user.id,
        email: user.email,
        plan: plan.id,
        planName: plan.name,
        limits: plan.limits,
        iat: Math.floor(t / 1000),
        exp: Math.floor(exp / 1000),
      };
      return send(res, 200, { license: signLicense(payload, opts.licensePrivateKeyPem), expiresAt: new Date(exp).toISOString(), plan: plan.id });
    }

    // ── modelos ─────────────────────────────────────────────────────────
    if (path === "/v1/templates" && method === "GET") return send(res, 200, { templates: TEMPLATES });

    // ── pipelines na nuvem ──────────────────────────────────────────────
    if (path === "/v1/graphs" && method === "GET") {
      const user = authenticate(req);
      const plan = plans.effective(user.plan, user.planExpiresAt, now());
      return send(res, 200, { graphs: db.listGraphs(user.id), quota: { used: db.countGraphs(user.id), max: plan.limits.maxCloudGraphs } });
    }

    if (path === "/v1/graphs" && method === "POST") {
      const user = authenticate(req);
      const { graph, doc, plan } = checkGraph(await readJson(req), user);
      const id = randomUUID();
      const created = db.createGraph({ id, userId: user.id, name: graph.name, doc, now: now().toISOString(), maxGraphs: plan.limits.maxCloudGraphs });
      if (!created.ok) {
        throw new HttpError(403, "plan_limit", `O plano ${plan.name} guarda até ${plan.limits.maxCloudGraphs} pipeline(s) na nuvem.`, { limit: "maxCloudGraphs", max: plan.limits.maxCloudGraphs });
      }
      return send(res, 201, { id, version: 1 });
    }

    if (seg[1] === "graphs" && seg.length === 3) {
      const user = authenticate(req);
      const id = seg[2]!;
      const notFound = new HttpError(404, "not_found", "Pipeline não encontrado.");
      if (!UUID_RE.test(id)) throw notFound;

      if (method === "GET") {
        const row = db.getGraph(user.id, id);
        if (!row) throw notFound;
        return send(res, 200, { id: row.id, version: row.version, updatedAt: row.updatedAt, graph: JSON.parse(row.doc) as unknown }, { ETag: `"${row.version}"` });
      }
      if (method === "PUT") {
        const expected = ifMatch(req);
        const { graph, doc } = checkGraph(await readJson(req), user);
        const out = db.updateGraph({ id, userId: user.id, name: graph.name, doc, expectedVersion: expected, now: now().toISOString() });
        if (out.ok) return send(res, 200, { id, version: out.version }, { ETag: `"${out.version}"` });
        if (out.reason === "not_found") throw notFound;
        throw new HttpError(409, "conflict", "Este pipeline mudou na nuvem desde que você o abriu.", { currentVersion: out.currentVersion });
      }
      if (method === "DELETE") {
        if (!db.deleteGraph(user.id, id)) throw notFound;
        return send(res, 204);
      }
    }

    throw new HttpError(404, "not_found", "Rota inexistente.");
  }

  const handler: RequestListener = (req, res) => {
    route(req, res).catch((err: unknown) => {
      if (res.headersSent) return void res.end();
      if (err instanceof HttpError) {
        return send(res, err.status, { error: { code: err.code, message: err.message, ...err.extra } }, err.headers);
      }
      console.error("erro interno:", err instanceof Error ? (err.stack ?? err.message) : err);
      send(res, 500, { error: { code: "internal", message: "Erro interno do servidor." } });
    });
  };

  return { handler, sweep: () => db.purgeSessions(now().toISOString()) };
}
