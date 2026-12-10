import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { EventSink, FailureReason, RunEvent, RunStatus, WorkspaceInfo, FileRef, TokenUsage } from "@malha/engine";

// SQLite embutido do Node (`node:sqlite`): sem dependência nativa para compilar,
// o que simplifica o instalador. Aviso: a API ainda é marcada como experimental.

export interface RunRow {
  id: string;
  graphId: string;
  task: string;
  cwd: string;
  /** "running" enquanto não há run.finished. */
  status: RunStatus | "running";
  reason: FailureReason | null;
  message: string | null;
  costUsd: number;
  startedAt: string;
  finishedAt: string | null;
}

/** Uma conversa do modo chat: cada pedido é uma run comum (tabela `runs`), ligada à conversa pela mensagem. */
export interface ConversationRow {
  id: string;
  graphId: string;
  title: string;
  /** Pasta que a pessoa escolheu. */
  cwd: string;
  /** Onde os agentes trabalham: a própria pasta, ou o worktree da conversa. */
  workCwd: string;
  workspace: WorkspaceInfo | null;
  /** Sessão de cada agente que lembra da conversa (nó → id da sessão). */
  sessions: Record<string, string>;
  costUsd: number;
  /** "active": aceita pedidos; integrada ou descartada, o worktree já não existe. */
  state: "active" | "integrated" | "discarded";
  createdAt: string;
  updatedAt: string;
  /** Sessão de revisão (de um PR ou branch): o que se revisa e o estado dos comentários. O app define o formato. */
  review?: Record<string, unknown> | null;
}

export interface MessageRow {
  conversationId: string;
  seq: number;
  role: "user" | "assistant";
  text: string;
  /** A run que atendeu o pedido (nas respostas). */
  runId: string | null;
  costUsd: number;
  /** Nas respostas: como a run terminou. */
  status: RunStatus | null;
  ts: string;
  /** Arquivos e imagens: os que a pessoa anexou (pedido) ou os que os agentes entregaram (resposta). */
  attachments?: FileRef[];
  /** Nas respostas: os tokens que todas as etapas do pedido gastaram. */
  usage?: TokenUsage;
  /** Nas respostas: o recibo do pedido (tempo e o que foi conferido depois). O app define o formato. */
  receipt?: Record<string, unknown>;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS runs (
  id          TEXT PRIMARY KEY,
  graph_id    TEXT NOT NULL,
  task        TEXT NOT NULL,
  cwd         TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'running',
  reason      TEXT,
  message     TEXT,
  cost_usd    REAL NOT NULL DEFAULT 0,
  started_at  TEXT NOT NULL,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS events (
  run_id  TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  seq     INTEGER NOT NULL,
  ts      TEXT NOT NULL,
  type    TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (run_id, seq)
);
CREATE TABLE IF NOT EXISTS conversations (
  id          TEXT PRIMARY KEY,
  graph_id    TEXT NOT NULL,
  title       TEXT NOT NULL,
  cwd         TEXT NOT NULL,
  work_cwd    TEXT NOT NULL,
  workspace   TEXT,
  sessions    TEXT NOT NULL DEFAULT '{}',
  cost_usd    REAL NOT NULL DEFAULT 0,
  state       TEXT NOT NULL DEFAULT 'active',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS automations (
  id          TEXT PRIMARY KEY,
  data        TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agents (
  id          TEXT PRIMARY KEY,
  data        TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tickets (
  id          TEXT PRIMARY KEY,
  repo        TEXT NOT NULL,
  data        TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit (
  id          TEXT PRIMARY KEY,
  at          TEXT NOT NULL,
  kind        TEXT NOT NULL,
  data        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_by_time ON audit(at);
CREATE TABLE IF NOT EXISTS lessons (
  id          TEXT PRIMARY KEY,
  agent_key   TEXT NOT NULL,
  data        TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS lessons_by_key ON lessons(agent_key, created_at);
CREATE TABLE IF NOT EXISTS projects (
  id          TEXT PRIMARY KEY,
  data        TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  seq             INTEGER NOT NULL,
  role            TEXT NOT NULL,
  text            TEXT NOT NULL,
  run_id          TEXT,
  cost_usd        REAL NOT NULL DEFAULT 0,
  status          TEXT,
  ts              TEXT NOT NULL,
  PRIMARY KEY (conversation_id, seq)
);
`;

/** Guarda runs e seus eventos. Plugue como `sink` do engine. */
export class SqliteRunStore implements EventSink {
  private db: DatabaseSync;

  /** `path` pode ser ":memory:" (testes). */
  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
    // Bancos de antes dos anexos.
    const cols = this.db.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === "attachments")) this.db.exec("ALTER TABLE messages ADD COLUMN attachments TEXT");
    // E de antes dos tokens por mensagem.
    if (!cols.some((c) => c.name === "usage")) this.db.exec("ALTER TABLE messages ADD COLUMN usage TEXT");
    // E de antes do recibo por pedido.
    if (!cols.some((c) => c.name === "receipt")) this.db.exec("ALTER TABLE messages ADD COLUMN receipt TEXT");
    // E de antes das sessões de revisão.
    const convCols = this.db.prepare("PRAGMA table_info(conversations)").all() as Array<{ name: string }>;
    if (!convCols.some((c) => c.name === "review")) this.db.exec("ALTER TABLE conversations ADD COLUMN review TEXT");
  }

  emit(event: RunEvent): void {
    this.db.exec("BEGIN");
    try {
      if (event.type === "run.started") {
        this.db
          .prepare("INSERT INTO runs (id, graph_id, task, cwd, started_at) VALUES (?, ?, ?, ?, ?)")
          .run(event.runId, event.graphId, event.task, event.cwd, event.ts);
      }
      this.db
        .prepare("INSERT INTO events (run_id, seq, ts, type, payload) VALUES (?, ?, ?, ?, ?)")
        .run(event.runId, event.seq, event.ts, event.type, JSON.stringify(event));
      if (event.type === "run.resumed") {
        // A run volta a estar em andamento: limpa o desfecho anterior (mesmo runId, seq continua).
        this.db
          .prepare("UPDATE runs SET status = 'running', reason = NULL, message = NULL, finished_at = NULL WHERE id = ?")
          .run(event.runId);
      }
      if (event.type === "run.finished") {
        this.db
          .prepare("UPDATE runs SET status = ?, reason = ?, message = ?, cost_usd = ?, finished_at = ? WHERE id = ?")
          .run(event.status, event.reason ?? null, event.message ?? null, event.costUsd, event.ts, event.runId);
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  listRuns(limit = 50): RunRow[] {
    const rows = this.db.prepare("SELECT * FROM runs ORDER BY started_at DESC LIMIT ?").all(limit);
    return rows.map(toRunRow);
  }

  getRun(id: string): RunRow | undefined {
    const row = this.db.prepare("SELECT * FROM runs WHERE id = ?").get(id);
    return row ? toRunRow(row) : undefined;
  }

  /** As runs que começaram desde `since` (ISO), mais recentes primeiro. */
  listRunsSince(since: string, limit = 2000): RunRow[] {
    return this.db.prepare("SELECT * FROM runs WHERE started_at >= ? ORDER BY started_at DESC LIMIT ?").all(since, limit).map(toRunRow);
  }

  /** Só os eventos de certos tipos (sem ler o andamento inteiro). */
  getEventsOfTypes(runId: string, types: string[]): RunEvent[] {
    if (!types.length) return [];
    const rows = this.db.prepare(`SELECT payload FROM events WHERE run_id = ? AND type IN (${types.map(() => "?").join(", ")}) ORDER BY seq`).all(runId, ...types);
    return rows.map((r) => JSON.parse(r.payload as string) as RunEvent);
  }

  // ── Tickets (issues que foram para um agente) ──────────────────────────

  saveTicket<T extends { id: string; repo: string; updatedAt: string }>(t: T): void {
    this.db
      .prepare("INSERT INTO tickets (id, repo, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at")
      .run(t.id, t.repo, JSON.stringify(t), t.updatedAt);
  }

  getTicket<T>(id: string): T | undefined {
    const row = this.db.prepare("SELECT data FROM tickets WHERE id = ?").get(id);
    return row ? (JSON.parse(row.data as string) as T) : undefined;
  }

  listTickets<T>(repo: string): T[] {
    return this.db
      .prepare("SELECT data FROM tickets WHERE repo = ? ORDER BY updated_at DESC")
      .all(repo)
      .map((r) => JSON.parse(r.data as string) as T);
  }

  // ── Registro do que você fez fora das runs (merge, PR, lições…) ─────────

  addAudit<T extends { id: string; at: string; kind: string }>(entry: T): void {
    this.db.prepare("INSERT OR REPLACE INTO audit (id, at, kind, data) VALUES (?, ?, ?, ?)").run(entry.id, entry.at, entry.kind, JSON.stringify(entry));
  }

  /** Desde `since` (ISO), mais recentes primeiro. */
  listAudit<T>(since: string, limit = 2000): T[] {
    return this.db
      .prepare("SELECT data FROM audit WHERE at >= ? ORDER BY at DESC LIMIT ?")
      .all(since, limit)
      .map((r) => JSON.parse(r.data as string) as T);
  }

  getEvents(runId: string): RunEvent[] {
    const rows = this.db.prepare("SELECT payload FROM events WHERE run_id = ? ORDER BY seq").all(runId);
    return rows.map((r) => JSON.parse(r.payload as string) as RunEvent);
  }

  // ── Conversas (modo chat) ─────────────────────────────────────────────

  createConversation(c: Pick<ConversationRow, "id" | "graphId" | "title" | "cwd" | "workCwd" | "workspace" | "review">): ConversationRow {
    const now = new Date().toISOString();
    this.db
      .prepare("INSERT INTO conversations (id, graph_id, title, cwd, work_cwd, workspace, review, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(c.id, c.graphId, c.title, c.cwd, c.workCwd, c.workspace ? JSON.stringify(c.workspace) : null, c.review ? JSON.stringify(c.review) : null, now, now);
    return this.getConversation(c.id)!;
  }

  getConversation(id: string): ConversationRow | undefined {
    const row = this.db.prepare("SELECT * FROM conversations WHERE id = ?").get(id);
    return row ? toConversationRow(row) : undefined;
  }

  /** Mais recentes primeiro; com `graphId`, só as daquele pipeline. */
  listConversations(graphId?: string, limit = 50): ConversationRow[] {
    const rows = graphId
      ? this.db.prepare("SELECT * FROM conversations WHERE graph_id = ? ORDER BY updated_at DESC LIMIT ?").all(graphId, limit)
      : this.db.prepare("SELECT * FROM conversations ORDER BY updated_at DESC LIMIT ?").all(limit);
    return rows.map(toConversationRow);
  }

  updateConversation(id: string, patch: Partial<Pick<ConversationRow, "title" | "sessions" | "costUsd" | "state" | "review">>): ConversationRow {
    const sets: string[] = ["updated_at = ?"];
    const args: Array<string | number | null> = [new Date().toISOString()];
    if (patch.title !== undefined) sets.push("title = ?"), args.push(patch.title);
    if (patch.sessions !== undefined) sets.push("sessions = ?"), args.push(JSON.stringify(patch.sessions));
    if (patch.costUsd !== undefined) sets.push("cost_usd = ?"), args.push(patch.costUsd);
    if (patch.state !== undefined) sets.push("state = ?"), args.push(patch.state);
    if (patch.review !== undefined) sets.push("review = ?"), args.push(patch.review ? JSON.stringify(patch.review) : null);
    this.db.prepare(`UPDATE conversations SET ${sets.join(", ")} WHERE id = ?`).run(...args, id);
    const row = this.getConversation(id);
    if (!row) throw new Error("conversa não encontrada");
    return row;
  }

  addMessage(m: Omit<MessageRow, "seq" | "ts">): MessageRow {
    const ts = new Date().toISOString();
    this.db.exec("BEGIN");
    try {
      const last = this.db.prepare("SELECT MAX(seq) AS seq FROM messages WHERE conversation_id = ?").get(m.conversationId) as { seq: number | null };
      const seq = (last.seq ?? 0) + 1;
      this.db
        .prepare("INSERT INTO messages (conversation_id, seq, role, text, run_id, cost_usd, status, ts, attachments, usage, receipt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(m.conversationId, seq, m.role, m.text, m.runId, m.costUsd, m.status, ts, m.attachments?.length ? JSON.stringify(m.attachments) : null, m.usage ? JSON.stringify(m.usage) : null, m.receipt ? JSON.stringify(m.receipt) : null);
      this.db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(ts, m.conversationId);
      this.db.exec("COMMIT");
      return { ...m, seq, ts };
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  listMessages(conversationId: string): MessageRow[] {
    const rows = this.db.prepare("SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq").all(conversationId);
    return rows.map((r) => ({
      conversationId: r.conversation_id as string,
      seq: r.seq as number,
      role: r.role as MessageRow["role"],
      text: r.text as string,
      runId: (r.run_id as string | null) ?? null,
      costUsd: r.cost_usd as number,
      status: (r.status as RunStatus | null) ?? null,
      ts: r.ts as string,
      ...(r.attachments ? { attachments: JSON.parse(r.attachments as string) as FileRef[] } : {}),
      ...(r.usage ? { usage: JSON.parse(r.usage as string) as TokenUsage } : {}),
      ...(r.receipt ? { receipt: JSON.parse(r.receipt as string) as Record<string, unknown> } : {}),
    }));
  }

  /** Troca o recibo de uma mensagem (as conferências terminam depois da resposta). */
  setMessageReceipt(conversationId: string, seq: number, receipt: Record<string, unknown>): void {
    this.db.prepare("UPDATE messages SET receipt = ? WHERE conversation_id = ? AND seq = ?").run(JSON.stringify(receipt), conversationId, seq);
  }

  // ── Gatilhos ativados ─────────────────────────────────────────────────

  saveAutomation<T extends { id: string }>(a: T): void {
    this.db.prepare("INSERT INTO automations (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data").run(a.id, JSON.stringify(a));
  }

  listAutomations<T>(): T[] {
    return this.db
      .prepare("SELECT data FROM automations")
      .all()
      .map((r) => JSON.parse(r.data as string) as T);
  }

  deleteAutomation(id: string): void {
    this.db.prepare("DELETE FROM automations WHERE id = ?").run(id);
  }

  // ── Agentes (perfis) ──────────────────────────────────────────────────

  saveAgent<T extends { id: string }>(agent: T): void {
    const now = new Date().toISOString();
    this.db
      .prepare("INSERT INTO agents (id, data, created_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at")
      .run(agent.id, JSON.stringify(agent), now, now);
  }

  getAgent<T>(id: string): T | undefined {
    const row = this.db.prepare("SELECT data FROM agents WHERE id = ?").get(id);
    return row ? (JSON.parse(row.data as string) as T) : undefined;
  }

  /** O mais recente primeiro. */
  listAgents<T>(): T[] {
    return this.db
      .prepare("SELECT data FROM agents ORDER BY created_at DESC")
      .all()
      .map((r) => JSON.parse(r.data as string) as T);
  }

  /** Apaga o perfil e o histórico de conversas dele (as runs continuam no histórico de execuções). */
  deleteAgent(id: string, graphId: string): void {
    this.db.prepare("DELETE FROM conversations WHERE graph_id = ?").run(graphId);
    this.db.prepare("DELETE FROM agents WHERE id = ?").run(id);
  }

  // ── Lições por agente ─────────────────────────────────────────────────

  saveLesson<T extends { id: string; key: string; createdAt: string }>(lesson: T): void {
    this.db
      .prepare("INSERT INTO lessons (id, agent_key, data, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET agent_key = excluded.agent_key, data = excluded.data")
      .run(lesson.id, lesson.key, JSON.stringify(lesson), lesson.createdAt);
  }

  getLesson<T>(id: string): T | undefined {
    const row = this.db.prepare("SELECT data FROM lessons WHERE id = ?").get(id);
    return row ? (JSON.parse(row.data as string) as T) : undefined;
  }

  /** As lições de um agente (ou de todos), as mais novas primeiro. */
  listLessons<T>(key?: string): T[] {
    const rows = key
      ? this.db.prepare("SELECT data FROM lessons WHERE agent_key = ? ORDER BY created_at DESC").all(key)
      : this.db.prepare("SELECT data FROM lessons ORDER BY created_at DESC").all();
    return rows.map((r) => JSON.parse(r.data as string) as T);
  }

  deleteLesson(id: string): void {
    this.db.prepare("DELETE FROM lessons WHERE id = ?").run(id);
  }

  /** Ao apagar um agente, as lições dele vão junto. */
  deleteLessonsOf(key: string): void {
    this.db.prepare("DELETE FROM lessons WHERE agent_key = ?").run(key);
  }

  // ── Projetos (espaços de trabalho por aplicação) ──────────────────────

  saveProject<T extends { id: string }>(project: T): void {
    const now = new Date().toISOString();
    this.db
      .prepare("INSERT INTO projects (id, data, created_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at")
      .run(project.id, JSON.stringify(project), now, now);
  }

  getProject<T>(id: string): T | undefined {
    const row = this.db.prepare("SELECT data FROM projects WHERE id = ?").get(id);
    return row ? (JSON.parse(row.data as string) as T) : undefined;
  }

  /** Na ordem em que foram criados. */
  listProjects<T>(): T[] {
    return this.db
      .prepare("SELECT data FROM projects ORDER BY created_at ASC")
      .all()
      .map((r) => JSON.parse(r.data as string) as T);
  }

  /** Apaga só o projeto: agentes, pipelines e execuções continuam (os agentes viram gerais). */
  deleteProject(id: string): void {
    this.db.prepare("DELETE FROM projects WHERE id = ?").run(id);
  }

  /** Pedidos atendidos e custo por pipeline/agente, desde `since` (ISO). */
  conversationUsage(since: string): Array<{ graphId: string; requests: number; costUsd: number }> {
    return this.db
      .prepare(
        "SELECT c.graph_id AS graph_id, COUNT(*) AS requests, COALESCE(SUM(m.cost_usd), 0) AS cost FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.role = 'assistant' AND m.ts >= ? GROUP BY c.graph_id",
      )
      .all(since)
      .map((r) => ({ graphId: r.graph_id as string, requests: r.requests as number, costUsd: r.cost as number }));
  }

  close(): void {
    this.db.close();
  }
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string") return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toConversationRow(r: Record<string, unknown>): ConversationRow {
  return {
    id: r.id as string,
    graphId: r.graph_id as string,
    title: r.title as string,
    cwd: r.cwd as string,
    workCwd: r.work_cwd as string,
    workspace: parseJson<WorkspaceInfo | null>(r.workspace, null),
    sessions: parseJson<Record<string, string>>(r.sessions, {}),
    costUsd: r.cost_usd as number,
    state: r.state as ConversationRow["state"],
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
    review: parseJson<Record<string, unknown> | null>(r.review, null),
  };
}

function toRunRow(r: Record<string, unknown>): RunRow {
  return {
    id: r.id as string,
    graphId: r.graph_id as string,
    task: r.task as string,
    cwd: r.cwd as string,
    status: r.status as RunRow["status"],
    reason: (r.reason as FailureReason | null) ?? null,
    message: (r.message as string | null) ?? null,
    costUsd: r.cost_usd as number,
    startedAt: r.started_at as string,
    finishedAt: (r.finished_at as string | null) ?? null,
  };
}
