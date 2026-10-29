import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { EventSink, FailureReason, RunEvent, RunStatus } from "@malha/engine";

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

  getEvents(runId: string): RunEvent[] {
    const rows = this.db.prepare("SELECT payload FROM events WHERE run_id = ? ORDER BY seq").all(runId);
    return rows.map((r) => JSON.parse(r.payload as string) as RunEvent);
  }

  close(): void {
    this.db.close();
  }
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
