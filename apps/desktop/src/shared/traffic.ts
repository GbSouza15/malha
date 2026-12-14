import { fenceExternal } from "./fence";

// A aba Tráfego: o que o Navegador da sessão pediu ao app (só localhost), para ver, reenviar mudando, fazer Fuzz e
// pedir à IA ideias de ataque. Tokens, cookies e senhas chegam aqui já trocados por MASK; quem manda o pedido é o
// processo principal, que põe os valores de volta (a tela e a IA nunca veem).

export const MASK = "••••";

export interface TrafficEntry {
  id: string;
  method: string;
  url: string;
  /** null: ainda esperando, ou falhou (veja `error`). */
  status: number | null;
  ms: number | null;
  size: number | null;
  /** Document, XHR, Fetch, Script, Image… (do Chromium). */
  type: string;
  at: string;
  error?: string;
}

export interface TrafficRequest {
  method: string;
  url: string;
  headers: Array<[string, string]>;
  body: string;
}

export interface TrafficResponse {
  status: number;
  statusText: string;
  headers: Array<[string, string]>;
  body: string;
  ms: number;
  size: number;
  truncated?: boolean;
}

export interface TrafficDetail {
  entry: TrafficEntry;
  request: TrafficRequest;
  response: TrafficResponse | null;
}

export interface TrafficState {
  recording: boolean;
  entries: TrafficEntry[];
}

/** O pedido como texto para editar: "MÉTODO URL", os cabeçalhos e, depois de uma linha em branco, o corpo. */
export function requestText(r: TrafficRequest): string {
  return [`${r.method} ${r.url}`, ...r.headers.filter(([k]) => !k.startsWith(":")).map(([k, v]) => `${k}: ${v}`), "", r.body].join("\n");
}

export function parseRequestText(text: string): TrafficRequest {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const first = /^\s*([A-Za-z]{3,10})\s+(\S+)/.exec(lines[0] ?? "");
  if (!first) throw new Error("a primeira linha precisa ser o método e o endereço (ex.: GET http://localhost:3000/)");
  const headers: Array<[string, string]> = [];
  let i = 1;
  for (; i < lines.length && lines[i]!.trim() !== ""; i++) {
    const line = lines[i]!;
    const c = line.indexOf(":", line.startsWith(":") ? 1 : 0);
    if (c <= 0) throw new Error(`linha ${i + 1}: escreva o cabeçalho como "Nome: valor"`);
    headers.push([line.slice(0, c).trim(), line.slice(c + 1).trim()]);
  }
  return { method: first[1]!.toUpperCase(), url: first[2]!, headers, body: lines.slice(i + 1).join("\n") };
}

/** Os tipos que são "do app" (páginas e chamadas), não arquivos estáticos. */
export const APP_TYPES = new Set(["Document", "XHR", "Fetch", "Other", "EventSource", "WebSocket"]);

// ── Fuzz ──────────────────────────────────────────────────────────────────

/** Onde o Fuzz troca o valor: entre dois §. */
export const FUZZ_MARK = "§";

export type FuzzListId = "sql" | "xss" | "paths" | "numbers" | "commands";

export const FUZZ_LISTS: Record<FuzzListId, string[]> = {
  sql: ["'", "''", "' OR '1'='1", "' OR 1=1--", "\" OR \"1\"=\"1", "1' AND SLEEP(3)--", "1; SELECT pg_sleep(3)--", "' UNION SELECT NULL--", "admin'--", "1 OR 1=1", "')) OR (('1'='1", "%27"],
  xss: ["<script>alert(1)</script>", "\"><svg onload=alert(1)>", "'><img src=x onerror=alert(1)>", "javascript:alert(1)", "<iframe src=javascript:alert(1)>", "{{7*7}}", "${7*7}", "<details open ontoggle=alert(1)>"],
  paths: ["../../../../etc/passwd", "..\\..\\..\\windows\\win.ini", "%2e%2e%2f%2e%2e%2fetc%2fpasswd", "/etc/passwd", "....//....//etc/passwd", "file:///etc/passwd", "..%00/"],
  numbers: ["0", "-1", "-999999", "2147483648", "99999999999999999999", "1.5", "NaN", "1e309", "null", "true", "[]", "{}", ""],
  commands: ["; id", "| id", "&& whoami", "`id`", "$(id)", "; sleep 3", "| ping -n 3 127.0.0.1", "\n id"],
};

export const FUZZ_MAX = 500;

export interface FuzzRow {
  payload: string;
  status: number | null;
  ms: number;
  size: number;
  /** O que fugiu do normal (vazio: igual ao pedido original). */
  flags: string[];
  error?: string;
}

export interface FuzzProgress {
  runId: string;
  done: number;
  total: number;
  rows: FuzzRow[];
  finished: boolean;
  error?: string;
}

/** Quantos trechos marcados com § há no pedido (cada par conta 1). */
export function fuzzMarks(req: TrafficRequest): number {
  const all = [req.url, req.body, ...req.headers.map(([, v]) => v)].join("\n");
  const n = all.split(FUZZ_MARK).length - 1;
  return n % 2 === 0 ? n / 2 : -1;
}

/** Troca cada trecho §…§ pelo valor (ou, sem valor, tira só os §: o pedido original). */
export function fillMarks(req: TrafficRequest, value?: string): TrafficRequest {
  const fill = (s: string) => s.replace(/§([^§]*)§/g, (_m, original: string) => (value === undefined ? original : value));
  return { method: req.method, url: fill(req.url), body: fill(req.body), headers: req.headers.map(([k, v]) => [k, fill(v)]) };
}

const SQL_ERROR = /SQL syntax|mysql_|ORA-\d{4,5}|PostgreSQL|SQLITE_|SQLite|SQLSTATE|syntax error at or near|unterminated quoted string|ODBC|JDBC|Unclosed quotation mark/i;
const STACK = /\bat [\w$.<>]+ \([^)]*:\d+:\d+\)|Traceback \(most recent call last\)|Exception in thread|\.java:\d+\)|\.cs:line \d+|Fatal error: .* on line \d+/;

/** O que uma resposta do Fuzz tem de diferente do pedido original. */
export function fuzzFlags(payload: string, res: { status: number | null; ms: number; body: string }, base: { status: number | null; ms: number; body: string }): string[] {
  const flags: string[] = [];
  if (res.status !== null && res.status >= 500 && !(base.status !== null && base.status >= 500)) flags.push("erro 500");
  if (SQL_ERROR.test(res.body) && !SQL_ERROR.test(base.body)) flags.push("erro de banco na resposta");
  if (STACK.test(res.body) && !STACK.test(base.body)) flags.push("rastro de erro na resposta");
  if (/[<>"']/.test(payload) && payload.length > 3 && res.body.includes(payload)) flags.push("devolveu o texto sem escapar");
  if (res.ms > base.ms * 3 + 1500) flags.push("demorou bem mais");
  if (/root:x:0:0|\[fonts\]|\[extensions\]/i.test(res.body) && !/root:x:0:0/.test(base.body)) flags.push("devolveu um arquivo do servidor");
  if (!flags.length && res.status !== base.status && res.status !== null) flags.push(`código ${res.status} (original ${base.status ?? "—"})`);
  return flags;
}

/** Os "fortes" (erro, banco, reflexo…) vêm antes de "só mudou o código". */
export const fuzzStrong = (r: FuzzRow) => r.flags.some((f) => !f.startsWith("código "));

// ── "O que atacar aqui?" ─────────────────────────────────────────────────

export interface AttackIdea {
  title: string;
  why: string;
  /** O que muda no pedido. */
  method?: string;
  /** Caminho com consulta (começa com /), no lugar do original. */
  path?: string;
  setHeaders?: Record<string, string>;
  removeHeaders?: string[];
  body?: string;
  /** "blocked": o app deveria recusar (4xx); "ok": deveria aceitar. */
  expect: "blocked" | "ok";
}

export const IDEAS_BLOCK = "malha-testes";

const shortText = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

/** Lê as ideias do bloco ```malha-testes da resposta; ignora o que não segue o formato. */
export function parseIdeas(text: string): AttackIdea[] | null {
  const m = new RegExp("```" + IDEAS_BLOCK + "\\s*\\n([\\s\\S]*?)```").exec(text);
  if (!m) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(m[1]!);
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) return null;
  const ideas: AttackIdea[] = [];
  for (const r of raw.slice(0, 12) as Array<Record<string, unknown>>) {
    if (!r || typeof r !== "object") continue;
    const title = shortText(r.title, 140).trim();
    if (!title) continue;
    const idea: AttackIdea = { title, why: shortText(r.why, 400).trim(), expect: r.expect === "ok" ? "ok" : "blocked" };
    if (typeof r.method === "string" && /^[A-Z]{3,7}$/.test(r.method)) idea.method = r.method;
    if (typeof r.path === "string" && /^\/\S{0,500}$/.test(r.path)) idea.path = r.path;
    if (r.setHeaders && typeof r.setHeaders === "object" && !Array.isArray(r.setHeaders)) {
      const h: Record<string, string> = {};
      for (const [k, v] of Object.entries(r.setHeaders as Record<string, unknown>).slice(0, 10))
        if (/^[\w-]{1,60}$/.test(k) && typeof v === "string" && !/[\r\n]/.test(v)) h[k] = v.slice(0, 500);
      if (Object.keys(h).length) idea.setHeaders = h;
    }
    if (Array.isArray(r.removeHeaders)) idea.removeHeaders = r.removeHeaders.filter((x): x is string => typeof x === "string" && /^[\w-]{1,60}$/.test(x)).slice(0, 10);
    if (typeof r.body === "string") idea.body = r.body.slice(0, 20_000);
    ideas.push(idea);
  }
  return ideas;
}

/** O pedido com a mudança da ideia. */
export function applyIdea(req: TrafficRequest, idea: AttackIdea): TrafficRequest {
  let url = req.url;
  if (idea.path) {
    try {
      url = new URL(idea.path, req.url).toString();
    } catch {
      // caminho estranho: fica o original
    }
  }
  const drop = new Set((idea.removeHeaders ?? []).map((h) => h.toLowerCase()));
  const set = Object.entries(idea.setHeaders ?? {});
  const setNames = new Set(set.map(([k]) => k.toLowerCase()));
  const headers: Array<[string, string]> = [...req.headers.filter(([k]) => !drop.has(k.toLowerCase()) && !setNames.has(k.toLowerCase())), ...set];
  return { method: idea.method ?? req.method, url, headers, body: idea.body ?? req.body };
}

/** O resumo da mudança, para a tela ("tira Authorization · body: {...}"). */
export function ideaChange(idea: AttackIdea): string {
  return [
    idea.method ? `método ${idea.method}` : "",
    idea.path ? `caminho ${idea.path}` : "",
    ...Object.entries(idea.setHeaders ?? {}).map(([k, v]) => `${k}: ${v}`),
    ...(idea.removeHeaders ?? []).map((h) => `sem ${h}`),
    idea.body !== undefined ? `corpo ${idea.body.length > 80 ? `${idea.body.slice(0, 80)}…` : idea.body}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Se o resultado é o esperado: "blocked" quer 4xx (ou 3xx para o login); "ok" quer 2xx. */
export function ideaPassed(idea: AttackIdea, status: number | null): boolean {
  if (status === null) return idea.expect === "blocked";
  return idea.expect === "blocked" ? status >= 300 && status < 500 : status >= 200 && status < 300;
}

const asText = (r: TrafficRequest) => [`${r.method} ${r.url}`, ...r.headers.map(([k, v]) => `${k}: ${v}`), "", r.body].join("\n").trim();

/** O pedido para a IA: o pedido e a resposta (segredos já como ••••), e o formato da resposta. */
export function ideasPrompt(d: TrafficDetail): string {
  const res = d.response ? [`${d.response.status} ${d.response.statusText}`, ...d.response.headers.map(([k, v]) => `${k}: ${v}`), "", d.response.body.slice(0, 3000)].join("\n").trim() : "(sem resposta)";
  return [
    "Leia este pedido que o app fez (gravado na aba Tráfego) e sugira até 6 testes de regra de negócio e de permissão que um scanner automático não acha: trocar ids pelo de outro usuário, tirar o login, valores negativos ou absurdos, repetir a mesma ação, pular uma etapa, mudar campos que só o servidor deveria decidir.",
    `Não rode nada: só responda com um bloco \`\`\`${IDEAS_BLOCK} contendo um JSON (lista). Cada item: {"title": "...", "why": "o que mostraria", "method"?: "POST", "path"?: "/caminho?com=consulta", "setHeaders"?: {"Nome": "valor"}, "removeHeaders"?: ["Authorization"], "body"?: "corpo inteiro novo", "expect": "blocked" | "ok"}.`,
    `Valores ${MASK} são segredos escondidos de você: deixe ${MASK} onde quiser manter o valor original. O Malha roda só os testes que a pessoa marcar, só neste computador.`,
    fenceExternal("pedido-gravado", asText(d.request)),
    fenceExternal("resposta-gravada", res),
  ].join("\n\n");
}
