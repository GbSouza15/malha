import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Persistência do servidor (SQLite embutido do Node): contas, sessões e o catálogo de Ações.
//
// Bancos criados por versões antigas ainda têm as colunas users.plan e users.plan_expires_at e a tabela graphs.
// Ficam lá, sem uso: as consultas daqui leem as colunas pelo nome, o INSERT não cita plan (ela tem DEFAULT) e
// nada é apagado de um banco que já existe.

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id         TEXT PRIMARY KEY,
  email      TEXT NOT NULL UNIQUE,
  pass_hash  TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS catalog_actions (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  description TEXT NOT NULL,
  version     TEXT NOT NULL,
  author      TEXT,
  sends       INTEGER NOT NULL,
  hosts       TEXT NOT NULL,
  manifest    TEXT NOT NULL,
  installs    INTEGER NOT NULL DEFAULT 0,
  verified    INTEGER NOT NULL DEFAULT 0,
  hidden      INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS catalog_actions_owner ON catalog_actions(owner_id);
`;

export interface UserRow {
  id: string;
  email: string;
  passHash: string;
  createdAt: string;
}

type Raw = Record<string, unknown>;

/** As colunas lidas de users, sempre pelo nome (um banco antigo tem colunas a mais). */
const USER_COLS = "id, email, pass_hash, created_at";

const toUser = (r: Raw): UserRow => ({
  id: r["id"] as string,
  email: r["email"] as string,
  passHash: r["pass_hash"] as string,
  createdAt: r["created_at"] as string,
});

/** Uma Ação publicada no catálogo (o que todos veem; `ownerId` não sai do servidor). */
export interface CatalogRow {
  id: string;
  ownerId: string;
  name: string;
  description: string;
  version: string;
  author: string | null;
  sends: boolean;
  hosts: string[];
  manifest: string;
  installs: number;
  verified: boolean;
  hidden: boolean;
  createdAt: string;
  updatedAt: string;
}

const toCatalog = (r: Raw): CatalogRow => ({
  id: r["id"] as string,
  ownerId: r["owner_id"] as string,
  name: r["name"] as string,
  description: r["description"] as string,
  version: r["version"] as string,
  author: (r["author"] as string | null) ?? null,
  sends: r["sends"] === 1,
  hosts: JSON.parse(r["hosts"] as string) as string[],
  manifest: r["manifest"] as string,
  installs: r["installs"] as number,
  verified: r["verified"] === 1,
  hidden: r["hidden"] === 1,
  createdAt: r["created_at"] as string,
  updatedAt: r["updated_at"] as string,
});

export type PublishResult = { ok: true; created: boolean } | { ok: false; reason: "taken" | "same_version" };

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

  /** Cópia consistente do banco num arquivo novo, mesmo com o servidor rodando (VACUUM INTO). */
  backupTo(path: string): void {
    this.db.prepare("VACUUM INTO ?").run(path);
  }

  // ── usuários ──────────────────────────────────────────────────────────

  /** Devolve null se o e-mail já existe. */
  createUser(u: { id: string; email: string; passHash: string; now: string }): UserRow | null {
    try {
      this.db.prepare("INSERT INTO users (id, email, pass_hash, created_at) VALUES (?, ?, ?, ?)").run(u.id, u.email, u.passHash, u.now);
    } catch (err) {
      if (err instanceof Error && /UNIQUE/i.test(err.message)) return null;
      throw err;
    }
    return this.userById(u.id)!;
  }

  userByEmail(email: string): UserRow | undefined {
    const r = this.db.prepare(`SELECT ${USER_COLS} FROM users WHERE email = ?`).get(email);
    return r ? toUser(r) : undefined;
  }

  userById(id: string): UserRow | undefined {
    const r = this.db.prepare(`SELECT ${USER_COLS} FROM users WHERE id = ?`).get(id);
    return r ? toUser(r) : undefined;
  }

  // ── sessões (guarda só o hash do token) ───────────────────────────────

  createSession(tokenHash: string, userId: string, now: string, expiresAt: string): void {
    this.db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").run(tokenHash, userId, now, expiresAt);
  }

  userBySession(tokenHash: string, now: string): UserRow | undefined {
    const r = this.db
      .prepare("SELECT u.id, u.email, u.pass_hash, u.created_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?")
      .get(tokenHash, now);
    return r ? toUser(r) : undefined;
  }

  deleteSession(tokenHash: string): void {
    this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
  }

  purgeSessions(now: string): void {
    this.db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now);
  }

  // ── catálogo de Ações ─────────────────────────────────────────────────

  /** As visíveis, das verificadas e mais instaladas para as outras. `query` procura no id, nome e descrição. */
  listCatalog(query: string, limit: number, offset: number): CatalogRow[] {
    const like = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    return this.db
      .prepare(
        `SELECT * FROM catalog_actions WHERE hidden = 0 AND (? = '' OR id LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\')
         ORDER BY verified DESC, installs DESC, updated_at DESC LIMIT ? OFFSET ?`,
      )
      .all(query, like, like, like, limit, offset)
      .map(toCatalog);
  }

  catalogOwnedBy(ownerId: string): CatalogRow[] {
    return this.db.prepare("SELECT * FROM catalog_actions WHERE owner_id = ? ORDER BY updated_at DESC").all(ownerId).map(toCatalog);
  }

  getCatalog(id: string): CatalogRow | undefined {
    const r = this.db.prepare("SELECT * FROM catalog_actions WHERE id = ?").get(id);
    return r ? toCatalog(r) : undefined;
  }

  /**
   * Publica (ou atualiza, se for de quem publicou). O id é de quem publicou primeiro. Atualizar exige versão nova e
   * tira o selo de verificada: o que foi conferido era a versão anterior.
   */
  publishCatalog(a: { id: string; ownerId: string; name: string; description: string; version: string; author: string | null; sends: boolean; hosts: string[]; manifest: string; now: string }): PublishResult {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const prev = this.getCatalog(a.id);
      if (prev && prev.ownerId !== a.ownerId) {
        this.db.exec("ROLLBACK");
        return { ok: false, reason: "taken" };
      }
      if (prev && prev.version === a.version) {
        this.db.exec("ROLLBACK");
        return { ok: false, reason: "same_version" };
      }
      if (prev) {
        this.db
          .prepare("UPDATE catalog_actions SET name = ?, description = ?, version = ?, author = ?, sends = ?, hosts = ?, manifest = ?, verified = 0, updated_at = ? WHERE id = ?")
          .run(a.name, a.description, a.version, a.author, a.sends ? 1 : 0, JSON.stringify(a.hosts), a.manifest, a.now, a.id);
      } else {
        this.db
          .prepare("INSERT INTO catalog_actions (id, owner_id, name, description, version, author, sends, hosts, manifest, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .run(a.id, a.ownerId, a.name, a.description, a.version, a.author, a.sends ? 1 : 0, JSON.stringify(a.hosts), a.manifest, a.now, a.now);
      }
      this.db.exec("COMMIT");
      return { ok: true, created: !prev };
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  unpublishCatalog(ownerId: string, id: string): boolean {
    return this.db.prepare("DELETE FROM catalog_actions WHERE id = ? AND owner_id = ?").run(id, ownerId).changes > 0;
  }

  countInstall(id: string): void {
    this.db.prepare("UPDATE catalog_actions SET installs = installs + 1 WHERE id = ? AND hidden = 0").run(id);
  }

  /** Moderação (linha de comando do servidor). */
  setCatalogFlag(id: string, flag: "verified" | "hidden", on: boolean): boolean {
    const col = flag === "verified" ? "verified" : "hidden";
    return this.db.prepare(`UPDATE catalog_actions SET ${col} = ? WHERE id = ?`).run(on ? 1 : 0, id).changes > 0;
  }
}
