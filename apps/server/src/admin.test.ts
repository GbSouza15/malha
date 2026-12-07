import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backup } from "./admin.js";
import { Db } from "./db.js";
import { RateLimiter } from "./ratelimit.js";
import { hashPassword, verifyPassword } from "./password.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "malha-srv-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("senha", () => {
  it("hash com parâmetros embutidos, salt único, confere certo e recusa errado ou hash corrompido", async () => {
    const h1 = await hashPassword("senha-bem-longa");
    const h2 = await hashPassword("senha-bem-longa");
    expect(h1).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(h1).not.toBe(h2);
    expect(await verifyPassword("senha-bem-longa", h1)).toBe(true);
    expect(await verifyPassword("senha-bem-longa!", h1)).toBe(false);
    expect(await verifyPassword("senha-bem-longa", "scrypt$1$2")).toBe(false);
    expect(await verifyPassword("senha-bem-longa", "md5$abc")).toBe(false);
  });
});

describe("limitador", () => {
  it("bloqueia ao passar do máximo e libera quando a janela passa", () => {
    let t = 0;
    const rl = new RateLimiter(2, 1000, () => t);
    expect(rl.retryAfter("k")).toBe(0);
    rl.record("k");
    rl.record("k");
    expect(rl.retryAfter("k")).toBe(1);
    t = 1001;
    expect(rl.retryAfter("k")).toBe(0);
  });
});

describe("backup", () => {
  it("copia o banco com o servidor aberto e fica só com as mais novas", () => {
    const db = new Db(join(dir, "malha-server.db"));
    db.createUser({ id: "u1", email: "ana@x.co", passHash: "h", now: "2026-12-02T00:00:00.000Z" });
    const out = join(dir, "backups");
    const t0 = Date.UTC(2026, 11, 2, 3);
    const files = [0, 1, 2].map((d) => backup(db, out, 2, new Date(t0 + d * 86_400_000)));
    expect(files[2]!.removed).toEqual(["malha-server-20261202-030000.db"]);
    const copy = new Db(files[2]!.file);
    expect(copy.userByEmail("ana@x.co")?.email).toBe("ana@x.co");
    copy.close();
    db.close();
    expect(() => backup(db, out, 0)).toThrow(/keep/);
  });
});

describe("banco de uma versão antiga", () => {
  it("abre um banco com as colunas de plano e a tabela graphs, sem mexer nelas, e cria conta e sessão normalmente", () => {
    const file = join(dir, "malha-server.db");
    const old = new DatabaseSync(file);
    old.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, pass_hash TEXT NOT NULL,
        plan TEXT NOT NULL DEFAULT 'free', plan_expires_at TEXT, created_at TEXT NOT NULL);
      CREATE TABLE graphs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL,
        doc TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      INSERT INTO users VALUES ('u0', 'velha@x.co', 'h', 'pro', '2027-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
      INSERT INTO graphs VALUES ('g0', 'u0', 'p', '{}', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    `);
    old.close();

    const db = new Db(file);
    expect(db.userByEmail("velha@x.co")).toEqual({ id: "u0", email: "velha@x.co", passHash: "h", createdAt: "2026-01-01T00:00:00.000Z" });
    const nova = db.createUser({ id: "u1", email: "nova@x.co", passHash: "h", now: "2026-12-06T00:00:00.000Z" });
    expect(nova).toEqual({ id: "u1", email: "nova@x.co", passHash: "h", createdAt: "2026-12-06T00:00:00.000Z" });
    db.createSession("t", "u1", "2026-12-06T00:00:00.000Z", "2027-01-06T00:00:00.000Z");
    expect(db.userBySession("t", "2026-12-07T00:00:00.000Z")?.email).toBe("nova@x.co");
    db.close();

    const raw = new DatabaseSync(file);
    expect(raw.prepare("SELECT plan FROM users WHERE id = 'u1'").get()?.["plan"]).toBe("free");
    expect(raw.prepare("SELECT COUNT(*) AS n FROM graphs").get()?.["n"]).toBe(1);
    raw.close();
  });

  it("um banco novo não cria as colunas de plano nem a tabela graphs", () => {
    const file = join(dir, "novo.db");
    new Db(file).close();
    const raw = new DatabaseSync(file);
    const cols = raw.prepare("PRAGMA table_info(users)").all().map((c) => c["name"]);
    expect(cols).toEqual(["id", "email", "pass_hash", "created_at"]);
    expect(raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'graphs'").get()).toBeUndefined();
    raw.close();
  });
});
