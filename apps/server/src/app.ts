import { randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import { BUILTIN_ACTIONS, checkManifest } from "@malha/actions";
import { TEMPLATES } from "@malha/templates";
import type { CatalogRow, Db, UserRow } from "./db.js";
import { DUMMY_HASH, hashPassword, PASSWORD_MAX, PASSWORD_MIN, sha256, verifyPassword } from "./password.js";
import { RateLimiter } from "./ratelimit.js";

// A API do servidor da comunidade: o catálogo de Ações, os modelos e as contas (que só servem para publicar Ações).

export interface AppOptions {
  db: Db;
  /** false = só quem já tem conta entra (útil para um piloto fechado). */
  signupOpen?: boolean;
  sessionTtlDays?: number;
  /** Atrás de um proxy reverso confiável: usa o IP de X-Forwarded-For nos limites de tentativa. */
  trustProxy?: boolean;
  now?: () => Date;
}

const DAY = 86_400_000;
const MAX_BODY = 1_000_000;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]+$/;
const ACTION_ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const MAX_ACTION_BYTES = 30_000;
/** Os ids das Ações que vêm com o app e o nome do produto como autor: ninguém publica se passando por eles. */
const RESERVED_ACTION_IDS = new Set(BUILTIN_ACTIONS.map((a) => a.id));
const RESERVED_AUTHOR = /\bmalha\b/i;
const CATALOG_PAGE = 50;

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
  const { db } = opts;
  const now = opts.now ?? (() => new Date());
  const sessionTtl = (opts.sessionTtlDays ?? 30) * DAY;
  const signupOpen = opts.signupOpen ?? true;

  const loginByPair = new RateLimiter(5, 15 * 60_000, () => now().getTime());
  const loginByIp = new RateLimiter(30, 15 * 60_000, () => now().getTime());
  const signupByIp = new RateLimiter(10, 60 * 60_000, () => now().getTime());
  const publishByUser = new RateLimiter(20, 60 * 60_000, () => now().getTime());
  const installByIp = new RateLimiter(120, 60 * 60_000, () => now().getTime());

  /** O que o catálogo mostra de uma Ação (sem quem é o dono). */
  const catalogEntry = (r: CatalogRow, mine = false) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    version: r.version,
    author: r.author,
    sends: r.sends,
    hosts: r.hosts,
    installs: r.installs,
    verified: r.verified,
    updatedAt: r.updatedAt,
    ...(mine ? { hidden: r.hidden } : {}),
  });

  const clientIp = (req: IncomingMessage): string => {
    if (opts.trustProxy) {
      const fwd = String(req.headers["x-forwarded-for"] ?? "").split(",");
      const last = fwd[fwd.length - 1]?.trim();
      if (last) return last;
    }
    return req.socket.remoteAddress ?? "desconhecido";
  };

  const publicUser = (u: UserRow) => ({ id: u.id, email: u.email });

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
    const seg = path.split("/").filter(Boolean); // ["v1", "actions", id]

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

    // ── modelos ─────────────────────────────────────────────────────────
    if (path === "/v1/templates" && method === "GET") return send(res, 200, { templates: TEMPLATES });

    // ── catálogo de Ações ───────────────────────────────────────────────
    // Ler é aberto (dá para conhecer antes de ter conta); publicar exige conta. O servidor confere cada Ação com
    // as mesmas regras do app (@malha/actions): só endereços declarados, https, moldes que existem.
    if (path === "/v1/actions" && method === "GET") {
      const q = (url.searchParams.get("q") ?? "").trim().slice(0, 100);
      const page = Math.max(0, Math.min(100, Number.parseInt(url.searchParams.get("page") ?? "0", 10) || 0));
      return send(res, 200, { actions: db.listCatalog(q, CATALOG_PAGE, page * CATALOG_PAGE).map((r) => catalogEntry(r)), page });
    }

    if (path === "/v1/actions" && method === "POST") {
      const user = authenticate(req);
      const wait = publishByUser.retryAfter(user.id);
      if (wait) throw new HttpError(429, "rate_limited", "Muitas publicações seguidas. Tente mais tarde.", {}, { "Retry-After": String(wait) });
      const body = await readJson(req);
      let manifest;
      try {
        manifest = checkManifest(body["manifest"]);
      } catch (err) {
        throw new HttpError(422, "invalid_action", `Ação inválida: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (RESERVED_ACTION_IDS.has(manifest.id)) throw new HttpError(409, "id_reserved", `O id "${manifest.id}" é de uma Ação que já vem com o Malha. Escolha outro.`);
      if (manifest.author && RESERVED_AUTHOR.test(manifest.author)) throw new HttpError(422, "author_reserved", "O autor não pode se apresentar como o Malha.");
      const doc = JSON.stringify(manifest);
      if (Buffer.byteLength(doc) > MAX_ACTION_BYTES) throw new HttpError(413, "too_large", "A Ação é grande demais para o catálogo.");
      publishByUser.record(user.id);
      const out = db.publishCatalog({
        id: manifest.id,
        ownerId: user.id,
        name: manifest.name,
        description: manifest.description,
        version: manifest.version,
        author: manifest.author ?? null,
        sends: manifest.sends,
        hosts: manifest.hosts,
        manifest: doc,
        now: now().toISOString(),
      });
      if (!out.ok && out.reason === "taken") throw new HttpError(409, "id_taken", `Já existe uma Ação "${manifest.id}" de outra pessoa no catálogo. Mude o id.`);
      if (!out.ok) throw new HttpError(409, "same_version", `A versão ${manifest.version} já está publicada. Mude a versão para publicar de novo.`);
      return send(res, out.created ? 201 : 200, { action: catalogEntry(db.getCatalog(manifest.id)!, true) });
    }

    if (path === "/v1/me/actions" && method === "GET") {
      const user = authenticate(req);
      return send(res, 200, { actions: db.catalogOwnedBy(user.id).map((r) => catalogEntry(r, true)) });
    }

    if (seg[1] === "actions" && (seg.length === 3 || (seg.length === 4 && seg[3] === "install"))) {
      const id = seg[2]!;
      const notFound = new HttpError(404, "not_found", "Ação não encontrada no catálogo.");
      if (!ACTION_ID_RE.test(id)) throw notFound;

      if (seg.length === 4 && method === "POST") {
        // Só a contagem de instalações (o app instala o que já mostrou à pessoa)
        const ip = clientIp(req);
        if (!installByIp.retryAfter(ip)) {
          installByIp.record(ip);
          db.countInstall(id);
        }
        return send(res, 204);
      }
      if (seg.length === 3 && method === "GET") {
        const row = db.getCatalog(id);
        if (!row || row.hidden) throw notFound;
        return send(res, 200, { action: catalogEntry(row), manifest: JSON.parse(row.manifest) as unknown });
      }
      if (seg.length === 3 && method === "DELETE") {
        const user = authenticate(req);
        if (!db.unpublishCatalog(user.id, id)) throw notFound;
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
