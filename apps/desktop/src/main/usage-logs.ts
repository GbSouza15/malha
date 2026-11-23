import { createReadStream, type Dirent, type Stats } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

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

/** Arquivos .jsonl mexidos desde `since` (uma sessão antiga sem mudanças não tem nada novo). Assíncrono: não trava o processo principal. */
async function jsonlFiles(root: string, since: number): Promise<Array<{ path: string; stat: Stats }>> {
  const out: Array<{ path: string; stat: Stats }> = [];
  const walk = async (dir: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return; // a pasta não existe ou sumiu no meio da varredura
    }
    await Promise.all(
      entries.map(async (d) => {
        const full = join(dir, d.name);
        if (d.isDirectory()) return walk(full);
        if (!d.name.endsWith(".jsonl")) return;
        try {
          const s = await stat(full);
          if (s.mtimeMs >= since) out.push({ path: full, stat: s });
        } catch {
          // o arquivo sumiu no meio da varredura
        }
      }),
    );
  };
  await walk(root);
  return out;
}

const NEWLINE = 0x0a;

const isJson = (s: string) => {
  try {
    JSON.parse(s);
    return true;
  } catch {
    return false;
  }
};

/**
 * Lê o arquivo do byte `start` até `end` (exclusivo) e entrega cada linha completa que contém um dos `needles` (as
 * outras nem viram texto). Devolve até onde leu: o fim da última linha completa. Uma última linha sem quebra só conta
 * se já for um JSON inteiro; senão ainda está sendo escrita e fica para a próxima leitura.
 */
export async function readLinesFrom(path: string, start: number, end: number, needles: readonly string[], fn: (line: string) => void): Promise<number> {
  if (end <= start) return start;
  const wanted = (b: Buffer) => needles.some((n) => b.includes(n));
  const text = (b: Buffer) => {
    const line = b.toString("utf8");
    return line.endsWith("\r") ? line.slice(0, -1) : line;
  };
  let pos = start; // posição no arquivo do começo do pedaço atual
  let consumed = start; // fim da última linha completa
  let pending: Buffer[] = []; // começo de uma linha que atravessa pedaços
  for await (const chunk of createReadStream(path, { start, end: end - 1 }) as AsyncIterable<Buffer>) {
    let from = 0;
    let nl = chunk.indexOf(NEWLINE);
    while (nl !== -1) {
      const piece = chunk.subarray(from, nl);
      const line = pending.length ? Buffer.concat([...pending, piece]) : piece;
      pending = [];
      if (wanted(line)) fn(text(line));
      consumed = pos + nl + 1;
      from = nl + 1;
      nl = chunk.indexOf(NEWLINE, from);
    }
    if (from < chunk.length) pending.push(chunk.subarray(from));
    pos += chunk.length;
  }
  if (pending.length) {
    const rest = Buffer.concat(pending);
    const line = wanted(rest) ? text(rest) : null;
    if (line !== null && isJson(line)) {
      fn(line);
      consumed = pos;
    }
  }
  return consumed;
}

/**
 * O que já foi lido de um arquivo. Os registros só crescem (linhas novas no fim), então a próxima leitura começa em
 * `offset` e soma ao que já estava contado, com o mesmo `seen` (Claude) ou o mesmo estado da sessão (Codex).
 */
interface FileState {
  /** Fim da última linha completa já lida. */
  offset: number;
  size: number;
  mtimeMs: number;
  ino: number;
  /** O começo do período lido: pedir um período mais antigo obriga a ler de novo do zero. */
  since: number;
  tally: Tally;
  seen: Set<string>;
  codex: CodexFileState;
}

/** Um estado por pasta e arquivo: são gigabytes de registro, e o entalhe e as telas atualizam a toda hora. */
const fileCache = new Map<string, Map<string, FileState>>();

/** Só as linhas com um destes trechos interessam (as mesmas que `readClaudeLine`/`readCodexLine` aceitam). */
const NEEDLES: Record<UsageSource, readonly string[]> = { claude: ['"usage"'], codex: ['"turn_context"', '"token_count"'] };

const freshState = (s: Stats, since: number): FileState => ({
  offset: 0,
  size: 0,
  mtimeMs: s.mtimeMs,
  ino: s.ino,
  since,
  tally: new Tally(),
  seen: new Set(),
  codex: { model: "?", lastTotal: 0 },
});

/** O arquivo foi trocado ou reescrito (não só cresceu): o que foi contado dele não vale mais. */
const replaced = (st: FileState, s: Stats) =>
  s.size < st.offset || (st.ino !== 0 && s.ino !== 0 && s.ino !== st.ino) || (s.mtimeMs < st.mtimeMs && s.size !== st.size);

const startOfDay = (ts: number) => {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

async function scan(source: UsageSource, root: string, sinceMs: number): Promise<UsageBucket[]> {
  // Conta dias inteiros: dá o mesmo resultado lendo do zero ou aos poucos (e as telas já agrupam por dia)
  const since = startOfDay(sinceMs);
  const from = localDate(since);
  let cache = fileCache.get(root);
  if (!cache) fileCache.set(root, (cache = new Map()));
  const listed = new Set<string>();
  const merged = new Map<string, UsageBucket>();
  for (const f of await jsonlFiles(root, since)) {
    listed.add(f.path);
    let st = cache.get(f.path);
    if (!st || st.since > since || replaced(st, f.stat)) st = freshState(f.stat, since);
    if (f.stat.size > st.offset) {
      const s = st;
      const read = (line: string) => (source === "claude" ? readClaudeLine(line, s.seen, s.since, s.tally) : readCodexLine(line, s.codex, s.since, s.tally));
      try {
        s.offset = await readLinesFrom(f.path, s.offset, f.stat.size, NEEDLES[source], read);
      } catch {
        // Sumiu ou ficou ilegível no meio da leitura: lê do zero da próxima vez
        cache.delete(f.path);
        continue;
      }
    }
    st.size = f.stat.size;
    st.mtimeMs = f.stat.mtimeMs;
    st.ino = f.stat.ino;
    cache.set(f.path, st);
    for (const b of st.tally.list()) {
      if (b.date < from) continue;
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
  // Arquivos apagados ou que saíram do período não ficam ocupando memória
  for (const p of [...cache.keys()]) if (!listed.has(p)) cache.delete(p);
  return [...merged.values()];
}

export const claudeLogsDir = (env: NodeJS.ProcessEnv = process.env) => join(env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude"), "projects");
export const codexLogsDir = (env: NodeJS.ProcessEnv = process.env) => join(env["CODEX_HOME"] ?? join(homedir(), ".codex"), "sessions");

/** Pedidos quase juntos (o entalhe, o Início e a tela de Uso) esperam a mesma varredura. */
const COALESCE_MS = 5 * 60_000;
const inflight = new Map<string, { since: number; promise: Promise<UsageBucket[]> }>();

/** Consumo por dia e modelo desde o começo do dia de `since` (milissegundos). Só lê o que foi escrito desde a última vez. */
export function scanUsageLogs(source: UsageSource, since: number, root = source === "claude" ? claudeLogsDir() : codexLogsDir()): Promise<UsageBucket[]> {
  const key = `${source}|${root}`;
  const cur = inflight.get(key);
  if (cur && Math.abs(cur.since - since) < COALESCE_MS) return cur.promise;
  // Uma de cada vez por pasta: duas leituras do mesmo arquivo ao mesmo tempo contariam as mesmas linhas duas vezes
  const before = cur ? cur.promise.catch(() => undefined) : Promise.resolve(undefined);
  const promise: Promise<UsageBucket[]> = before
    .then(() => scan(source, root, since))
    .finally(() => {
      if (inflight.get(key)?.promise === promise) inflight.delete(key);
    });
  inflight.set(key, { since, promise });
  return promise;
}

/** Esquece o que já foi lido (para os testes). */
export function resetUsageLogCache(): void {
  fileCache.clear();
  inflight.clear();
}

export { Tally };
