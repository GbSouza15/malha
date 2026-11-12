import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Persistência do servidor (SQLite embutido do Node). Toda consulta a dados de usuário filtra por user_id:
// um id de pipeline de outra conta é indistinguível de um que não existe.

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id              TEXT PRIMARY KEY,
  email           TEXT NOT NULL UNIQUE,
  pass_hash       TEXT NOT NULL,
  plan            TEXT NOT NULL DEFAULT 'free',
  plan_expires_at TEXT,
  created_at      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS graphs (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  doc        TEXT NOT NULL,
  version    INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS graphs_user ON graphs(user_id, updated_at DESC);
`;

export interface UserRow {
  id: string;
  email: string;
  passHash: string;
  plan: string;
  planExpiresAt: string | null;
  createdAt: string;
}

export interface GraphRow {
  id: string;
  name: string;
  doc: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

type Raw = Record<string, unknown>;

const toUser = (r: Raw): UserRow => ({
  id: r["id"] as string,
  email: r["email"] as string,
  passHash: r["pass_hash"] as string,
  plan: r["plan"] as string,
  planExpiresAt: (r["plan_expires_at"] as string | null) ?? null,
  createdAt: r["created_at"] as string,
});

const toGraph = (r: Raw): GraphRow => ({
  id: r["id"] as string,
  name: r["name"] as string,
  doc: r["doc"] as string,
  version: r["version"] as number,
  createdAt: r["created_at"] as string,
  updatedAt: r["updated_at"] as string,
});

export type UpdateResult = { ok: true; version: number } | { ok: false; reason: "not_found" | "conflict"; currentVersion?: number };

export class Db {
  private db: DatabaseSync;

  /** `path` pode ser ":memory:" (testes). */
  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  // ── usuários ──────────────────────────────────────────────────────────

  /** Devolve null se o e-mail já existe. */
  createUser(u: { id: string; email: string; passHash: string; now: string }): UserRow | null {
    try {
      this.db.prepare("INSERT INTO users (id, email, pass_hash, plan, created_at) VALUES (?, ?, ?, 'free', ?)").run(u.id, u.email, u.passHash, u.now);
    } catch (err) {
      if (err instanceof Error && /UNIQUE/i.test(err.message)) return null;
      throw err;
    }
    return this.userById(u.id)!;
  }

  userByEmail(email: string): UserRow | undefined {
    const r = this.db.prepare("SELECT * FROM users WHERE email = ?").get(email);
    return r ? toUser(r) : undefined;
  }

  userById(id: string): UserRow | undefined {
    const r = this.db.prepare("SELECT * FROM users WHERE id = ?").get(id);
    return r ? toUser(r) : undefined;
  }

  setPlan(email: string, plan: string, expiresAt: string | null): boolean {
    return this.db.prepare("UPDATE users SET plan = ?, plan_expires_at = ? WHERE email = ?").run(plan, expiresAt, email).changes > 0;
  }

  // ── sessões (guarda só o hash do token) ───────────────────────────────

  createSession(tokenHash: string, userId: string, now: string, expiresAt: string): void {
    this.db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").run(tokenHash, userId, now, expiresAt);
  }

  userBySession(tokenHash: string, now: string): UserRow | undefined {
    const r = this.db
      .prepare("SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?")
      .get(tokenHash, now);
    return r ? toUser(r) : undefined;
  }

  deleteSession(tokenHash: string): void {
    this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
  }

  purgeSessions(now: string): void {
    this.db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now);
  }

  // ── pipelines na nuvem ────────────────────────────────────────────────

  listGraphs(userId: string): Array<Omit<GraphRow, "doc">> {
    return this.db
      .prepare("SELECT id, name, version, created_at, updated_at FROM graphs WHERE user_id = ? ORDER BY updated_at DESC")
      .all(userId)
      .map((r) => ({ id: r["id"] as string, name: r["name"] as string, version: r["version"] as number, createdAt: r["created_at"] as string, updatedAt: r["updated_at"] as string }));
  }

  countGraphs(userId: string): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM graphs WHERE user_id = ?").get(userId)?.["n"] as number) ?? 0;
  }

  getGraph(userId: string, id: string): GraphRow | undefined {
    const r = this.db.prepare("SELECT id, name, doc, version, created_at, updated_at FROM graphs WHERE id = ? AND user_id = ?").get(id, userId);
    return r ? toGraph(r) : undefined;
  }

  /** Conta e insere numa transação só: duas criações simultâneas não passam juntas do limite. */
  createGraph(g: { id: string; userId: string; name: string; doc: string; now: string; maxGraphs: number }): { ok: true } | { ok: false; reason: "quota" } {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (this.countGraphs(g.userId) >= g.maxGraphs) {
        this.db.exec("ROLLBACK");
        return { ok: false, reason: "quota" };
      }
      this.db
        .prepare("INSERT INTO graphs (id, user_id, name, doc, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)")
        .run(g.id, g.userId, g.name, g.doc, g.now, g.now);
      this.db.exec("COMMIT");
      return { ok: true };
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /** Só grava se a versão que o cliente viu ainda é a atual (controle otimista de concorrência). */
  updateGraph(g: { id: string; userId: string; name: string; doc: string; expectedVersion: number; now: string }): UpdateResult {
    const res = this.db
      .prepare("UPDATE graphs SET name = ?, doc = ?, version = version + 1, updated_at = ? WHERE id = ? AND user_id = ? AND version = ?")
      .run(g.name, g.doc, g.now, g.id, g.userId, g.expectedVersion);
    if (res.changes > 0) return { ok: true, version: g.expectedVersion + 1 };
    const current = this.getGraph(g.userId, g.id);
    return current ? { ok: false, reason: "conflict", currentVersion: current.version } : { ok: false, reason: "not_found" };
  }

  deleteGraph(userId: string, id: string): boolean {
    return this.db.prepare("DELETE FROM graphs WHERE id = ? AND user_id = ?").run(id, userId).changes > 0;
  }
}
