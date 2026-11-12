import { createReadStream, existsSync, readdirSync, statSync, type Dirent } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

// Consumo contado nos registros que o Claude Code e o Codex gravam neste computador: é a base do "semanal" e do
// "mensal" em tokens, porque nem todo plano tem um limite mensal para mostrar. Não conta o que foi usado em outro
// computador nem no chat do claude.ai/ChatGPT, que não passam por esses arquivos.

export type UsageSource = "claude" | "codex";

/** Consumo de um dia num modelo. */
export interface UsageBucket {
  /** Data local: "2026-11-06". */
  date: string;
  model: string;
  /** Tokens de entrada que não vieram do cache. */
  input: number;
  output: number;
  /** Tokens relidos do cache: custam bem menos e dominariam a conta se somados aos outros. */
  cacheRead: number;
  /** Dos tokens de entrada, os escritos no cache: custam mais que a entrada comum (1,25× em 5 min, 2× em 1 hora). */
  cacheWrite5m: number;
  cacheWrite1h: number;
  /** Respostas do modelo. */
  responses: number;
}

const localDate = (ts: number) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

class Tally {
  private readonly map = new Map<string, UsageBucket>();
  add(ts: number, model: string, n: { input: number; output: number; cacheRead: number; cacheWrite5m?: number; cacheWrite1h?: number }) {
    const date = localDate(ts);
    const key = `${date}|${model}`;
    const b = this.map.get(key) ?? { date, model, input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, responses: 0 };
    b.input += n.input;
    b.output += n.output;
    b.cacheRead += n.cacheRead;
    b.cacheWrite5m += n.cacheWrite5m ?? 0;
    b.cacheWrite1h += n.cacheWrite1h ?? 0;
    b.responses++;
    this.map.set(key, b);
  }
  list = () => [...this.map.values()];
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Uma linha do registro do Claude Code; a mesma resposta aparece em várias linhas (uma por bloco): conta uma vez. */
export function readClaudeLine(line: string, seen: Set<string>, since: number, tally: Tally): void {
  if (!line.includes('"usage"')) return;
  let e: { type?: string; timestamp?: string; requestId?: string; message?: { id?: string; model?: string; usage?: Record<string, unknown> } };
  try {
    e = JSON.parse(line);
  } catch {
    return;
  }
  const u = e.message?.usage;
  if (e.type !== "assistant" || !u || !e.timestamp) return;
  const ts = Date.parse(e.timestamp);
  if (!(ts >= since)) return;
  const id = `${e.message?.id ?? ""}:${e.requestId ?? ""}`;
  if (id !== ":" && seen.has(id)) return;
  seen.add(id);
  // "<synthetic>" são mensagens que o próprio Claude Code escreve, sem chamar o modelo.
  if (e.message?.model === "<synthetic>") return;
  // A escrita no cache vem dividida por duração; o que não vier dividido conta como a de 5 minutos.
  const written = num(u["cache_creation_input_tokens"]);
  const split = (u["cache_creation"] ?? {}) as Record<string, unknown>;
  const w1h = Math.min(written, num(split["ephemeral_1h_input_tokens"]));
  tally.add(ts, e.message?.model ?? "?", {
    input: num(u["input_tokens"]) + written,
    output: num(u["output_tokens"]),
    cacheRead: num(u["cache_read_input_tokens"]),
    cacheWrite5m: written - w1h,
    cacheWrite1h: w1h,
  });
}

/** O estado de leitura de um arquivo de sessão do Codex: o modelo em uso e o total já contado. */
export interface CodexFileState {
  model: string;
  lastTotal: number;
}

/** O Codex repete o `token_count` sem trabalho novo: só conta quando o total da sessão anda. */
export function readCodexLine(line: string, state: CodexFileState, since: number, tally: Tally): void {
  const isModel = line.includes('"turn_context"');
  if (!isModel && !line.includes('"token_count"')) return;
  let e: { type?: string; timestamp?: string; payload?: { type?: string; model?: string; info?: { total_token_usage?: Record<string, unknown>; last_token_usage?: Record<string, unknown> } | null } };
  try {
    e = JSON.parse(line);
  } catch {
    return;
  }
  if (e.type === "turn_context") {
    if (e.payload?.model) state.model = e.payload.model;
    return;
  }
  const info = e.payload?.info;
  if (e.payload?.type !== "token_count" || !info?.last_token_usage || !e.timestamp) return;
  const total = num(info.total_token_usage?.["total_tokens"]);
  if (total <= state.lastTotal) return;
  state.lastTotal = total;
  const ts = Date.parse(e.timestamp);
  if (!(ts >= since)) return;
  const u = info.last_token_usage;
  const cached = num(u["cached_input_tokens"]);
  tally.add(ts, state.model, { input: Math.max(0, num(u["input_tokens"]) - cached), output: num(u["output_tokens"]), cacheRead: cached });
}

/** Arquivos .jsonl mexidos desde `since` (uma sessão antiga sem mudanças não tem nada novo). */
function jsonlFiles(root: string, since: number): Array<{ path: string; stamp: string }> {
  const out: Array<{ path: string; stamp: string }> = [];
  const walk = (dir: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of entries) {
      const full = join(dir, d.name);
      if (d.isDirectory()) walk(full);
      else if (d.name.endsWith(".jsonl")) {
        try {
          const s = statSync(full);
          if (s.mtimeMs >= since) out.push({ path: full, stamp: `${s.mtimeMs}:${s.size}` });
        } catch {
          // o arquivo sumiu no meio da varredura
        }
      }
    }
  };
  if (existsSync(root)) walk(root);
  return out;
}

async function forEachLine(path: string, fn: (line: string) => void): Promise<void> {
  const rl = createInterface({ input: createReadStream(path, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of rl) fn(line);
}

/** Cada arquivo só é lido de novo se mudou: são gigabytes de registro, e a tela pode atualizar a toda hora. */
const fileCache = new Map<string, { stamp: string; since: number; buckets: UsageBucket[] }>();

async function scan(source: UsageSource, root: string, since: number): Promise<UsageBucket[]> {
  const merged = new Map<string, UsageBucket>();
  for (const f of jsonlFiles(root, since)) {
    const cached = fileCache.get(f.path);
    let buckets: UsageBucket[];
    if (cached && cached.stamp === f.stamp && cached.since <= since) buckets = cached.buckets;
    else {
      const tally = new Tally();
      const seen = new Set<string>();
      const state: CodexFileState = { model: "?", lastTotal: 0 };
      await forEachLine(f.path, (line) => (source === "claude" ? readClaudeLine(line, seen, since, tally) : readCodexLine(line, state, since, tally))).catch(() => undefined);
      buckets = tally.list();
      fileCache.set(f.path, { stamp: f.stamp, since, buckets });
    }
    for (const b of buckets) {
      const key = `${b.date}|${b.model}`;
      const m = merged.get(key);
      if (m) {
        m.input += b.input;
        m.output += b.output;
        m.cacheRead += b.cacheRead;
        m.cacheWrite5m += b.cacheWrite5m;
        m.cacheWrite1h += b.cacheWrite1h;
        m.responses += b.responses;
      } else merged.set(key, { ...b });
    }
  }
  return [...merged.values()];
}

export const claudeLogsDir = (env: NodeJS.ProcessEnv = process.env) => join(env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude"), "projects");
export const codexLogsDir = (env: NodeJS.ProcessEnv = process.env) => join(env["CODEX_HOME"] ?? join(homedir(), ".codex"), "sessions");

/** Consumo por dia e modelo desde `since` (milissegundos). */
export function scanUsageLogs(source: UsageSource, since: number, root = source === "claude" ? claudeLogsDir() : codexLogsDir()): Promise<UsageBucket[]> {
  return scan(source, root, since);
}

export { Tally };
