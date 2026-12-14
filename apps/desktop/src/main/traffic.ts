import type { WebContents } from "electron";
import { fillMarks, FUZZ_MAX, fuzzFlags, fuzzStrong, MASK, type FuzzProgress, type FuzzRow, type TrafficDetail, type TrafficEntry, type TrafficRequest, type TrafficResponse, type TrafficState } from "../shared/traffic";
import { isLocalUrl } from "./proc";
import { zapExcludeRegex } from "./security";

// A aba Tráfego: grava o que o Navegador da sessão pede ao app (pelo depurador do Chromium que o Navegador já usa) e
// manda pedidos mudados (Reenviar, Fuzz, testes da IA). Só endereços deste computador. Os segredos (tokens, cookies,
// senhas) ficam aqui: a tela recebe MASK e, ao mandar, o MASK volta a ser o valor original.

const MAX_ENTRIES = 500;
const MAX_BODY = 200_000;
const SEND_TIMEOUT_MS = 20_000;

// ── Segredos ──────────────────────────────────────────────────────────────

const SECRET_HEADER = /^(authorization|proxy-authorization|cookie|set-cookie)$|token|secret|api[-_]?key|session|csrf|xsrf|auth/i;
const SECRET_KEY = "pass(?:word|wd)?|senha|secret|token|api[-_]?key|apikey|access[-_]?key|private[-_]?key|cvv|card[-_]?number|credit[-_]?card";
const JSON_SECRET = new RegExp(`("(?:[\\w-]*?)(?:${SECRET_KEY})(?:[\\w-]*?)"\\s*:\\s*)"((?:[^"\\\\]|\\\\.)*)"`, "gi");
const FORM_SECRET = new RegExp(`((?:^|[&?])[\\w.-]*?(?:${SECRET_KEY})[\\w.-]*?=)([^&#\\s]*)`, "gi");

/** O que foi escondido de um pedido, na ordem em que aparece (para pôr de volta). */
export interface Secrets {
  headers: Record<string, string[]>;
  url: string[];
  body: string[];
}

function maskHeader(name: string, value: string, keep: string[]): string {
  const n = name.toLowerCase();
  if (n === "cookie")
    return value
      .split(/;\s*/)
      .map((kv) => {
        const i = kv.indexOf("=");
        if (i < 0) return kv;
        keep.push(kv.slice(i + 1));
        return `${kv.slice(0, i)}=${MASK}`;
      })
      .join("; ");
  if (n === "set-cookie") {
    const i = value.indexOf("=");
    const end = value.indexOf(";");
    if (i < 0) return MASK;
    const v = value.slice(i + 1, end < 0 ? undefined : end);
    keep.push(v);
    return `${value.slice(0, i)}=${MASK}${end < 0 ? "" : value.slice(end)}`;
  }
  const scheme = /^(Bearer|Basic|Token|Digest)\s+(.+)$/i.exec(value);
  if (scheme) {
    keep.push(scheme[2]!);
    return `${scheme[1]} ${MASK}`;
  }
  keep.push(value);
  return MASK;
}

function maskText(text: string, keep: string[], form: boolean): string {
  let out = text.replace(JSON_SECRET, (_m, head: string, v: string) => (keep.push(v), `${head}"${MASK}"`));
  if (form) out = out.replace(FORM_SECRET, (_m, head: string, v: string) => (v ? (keep.push(v), `${head}${MASK}`) : `${head}`));
  return out;
}

/** O pedido como a tela vê (segredos como MASK) e o que foi escondido. */
export function maskRequest(req: TrafficRequest): { masked: TrafficRequest; secrets: Secrets } {
  const secrets: Secrets = { headers: {}, url: [], body: [] };
  const headers = req.headers.map(([k, v]): [string, string] => {
    if (!SECRET_HEADER.test(k)) return [k, v];
    const keep = (secrets.headers[k.toLowerCase()] ??= []);
    return [k, maskHeader(k, v, keep)];
  });
  const url = maskText(req.url, secrets.url, true);
  const form = /x-www-form-urlencoded/i.test(req.headers.find(([k]) => k.toLowerCase() === "content-type")?.[1] ?? "") || !/^\s*[{[]/.test(req.body);
  const body = maskText(req.body, secrets.body, form);
  return { masked: { method: req.method, url, headers, body }, secrets };
}

/** Os cabeçalhos de uma resposta como a tela vê. */
export function maskResponseHeaders(headers: Array<[string, string]>): Array<[string, string]> {
  return headers.map(([k, v]) => (SECRET_HEADER.test(k) ? [k, maskHeader(k, v, [])] : [k, v]));
}

/** Põe os valores originais no lugar dos MASK, na ordem (o que sobrar fica como está). */
export function unmask(req: TrafficRequest, s: Secrets | undefined): TrafficRequest {
  if (!s) return req;
  const fill = (text: string, list: string[] | undefined) => {
    let i = 0;
    return list?.length ? text.split(MASK).reduce((acc, part, n) => (n === 0 ? part : acc + (list[i++] ?? MASK) + part), "") : text;
  };
  return { method: req.method, url: fill(req.url, s.url), body: fill(req.body, s.body), headers: req.headers.map(([k, v]) => [k, fill(v, s.headers[k.toLowerCase()])]) };
}

/** Tira de um texto (resposta) qualquer segredo conhecido. */
export function scrub(text: string, s: Secrets | undefined): string {
  if (!s) return text;
  const all = [...Object.values(s.headers).flat(), ...s.url, ...s.body].filter((v) => v.length >= 4).sort((a, b) => b.length - a.length);
  let out = text;
  for (const v of all) out = out.split(v).join(MASK);
  return out;
}

// ── Mandar ────────────────────────────────────────────────────────────────

const HOP = new Set(["host", "content-length", "connection", "keep-alive", "transfer-encoding", "upgrade", "expect", "te", "trailer", "proxy-connection"]);
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/;

/** Confere o pedido antes de mandar: só localhost, fora do "Nunca atacar", cabeçalhos válidos. */
export function checkSend(req: TrafficRequest, neverAttack: string[]): void {
  if (!/^[A-Z]{3,10}$/.test(req.method)) throw new Error(`método inválido: ${req.method.slice(0, 20)}`);
  if (!isLocalUrl(req.url)) throw new Error("a aba Tráfego só manda pedidos para este computador (localhost)");
  for (const p of neverAttack) if (new RegExp(zapExcludeRegex(p)).test(req.url)) throw new Error(`${new URL(req.url).pathname} está em "Nunca atacar" deste projeto`);
  for (const [k, v] of req.headers) {
    if (k.startsWith(":")) continue;
    if (!HEADER_NAME.test(k)) throw new Error(`cabeçalho inválido: ${k.slice(0, 40)}`);
    if (/[\r\n\0]/.test(v)) throw new Error(`o valor de ${k} tem quebra de linha`);
  }
}

export async function sendRaw(req: TrafficRequest, signal?: AbortSignal): Promise<TrafficResponse & { fullBody: string }> {
  const headers = new Headers();
  for (const [k, v] of req.headers) if (!k.startsWith(":") && !HOP.has(k.toLowerCase())) headers.append(k, v);
  const timeout = AbortSignal.timeout(SEND_TIMEOUT_MS);
  const started = performance.now();
  const res = await fetch(req.url, {
    method: req.method,
    headers,
    body: req.method === "GET" || req.method === "HEAD" || !req.body ? undefined : req.body,
    redirect: "manual",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  const buf = new Uint8Array(await res.arrayBuffer());
  const ms = Math.round(performance.now() - started);
  const fullBody = new TextDecoder().decode(buf.subarray(0, MAX_BODY));
  const out: Array<[string, string]> = [];
  res.headers.forEach((v, k) => out.push([k, v]));
  for (const c of res.headers.getSetCookie?.() ?? []) if (!out.some(([k, v]) => k === "set-cookie" && v === c)) out.push(["set-cookie", c]);
  return { status: res.status, statusText: res.statusText, headers: out, body: fullBody, fullBody, ms, size: buf.length, ...(buf.length > MAX_BODY ? { truncated: true } : {}) };
}

// ── Gravar ────────────────────────────────────────────────────────────────

interface Stored {
  entry: TrafficEntry;
  request: TrafficRequest;
  secrets: Secrets;
  response: TrafficResponse | null;
  started: number;
  cdpId: string;
}

type CdpHeaders = Record<string, string>;
const pairs = (h: CdpHeaders | undefined): Array<[string, string]> =>
  Object.entries(h ?? {}).flatMap(([k, v]) => String(v).split("\n").map((x): [string, string] => [k, x]));

export class TrafficRecorder {
  private entries: Stored[] = [];
  private byCdp = new Map<string, Stored>();
  private rawReq = new Map<string, TrafficRequest>();
  private recording = false;
  private wc: WebContents | null = null;
  private seq = 0;
  private timer: NodeJS.Timeout | undefined;
  private fuzzes = new Map<string, AbortController>();

  constructor(private readonly emit: (s: TrafficState) => void) {}

  /** O Navegador abriu uma página nova (WebContents novo): passa a ouvir esse. */
  tap(wc: WebContents): void {
    this.wc = wc;
    wc.debugger.on("message", (_e, method: string, params: Record<string, unknown>) => this.onCdp(wc, method, params));
    if (this.recording) void wc.debugger.sendCommand("Network.enable", { maxPostDataSize: 65_536 }).catch(() => undefined);
  }

  state(): TrafficState {
    return { recording: this.recording, entries: this.entries.map((s) => s.entry) };
  }

  setRecording(on: boolean): TrafficState {
    this.recording = on;
    const wc = this.wc;
    if (wc && !wc.isDestroyed()) void wc.debugger.sendCommand(on ? "Network.enable" : "Network.disable", on ? { maxPostDataSize: 65_536 } : undefined).catch(() => undefined);
    this.push();
    return this.state();
  }

  clear(): TrafficState {
    this.entries = [];
    this.byCdp.clear();
    this.rawReq.clear();
    this.push();
    return this.state();
  }

  detail(id: string): TrafficDetail {
    const s = this.find(id);
    return { entry: s.entry, request: maskRequest(s.request).masked, response: s.response ? { ...s.response, headers: maskResponseHeaders(s.response.headers), body: scrub(s.response.body, s.secrets) } : null };
  }

  private find(id: string): Stored {
    const s = this.entries.find((e) => e.entry.id === id);
    if (!s) throw new Error("esse pedido saiu da lista (a aba guarda os últimos 500)");
    return s;
  }

  /** Manda o pedido (como a tela vê, com MASK) com os segredos do pedido gravado `fromId`. */
  async send(fromId: string, req: TrafficRequest, neverAttack: string[], signal?: AbortSignal): Promise<TrafficResponse> {
    const secrets = this.find(fromId).secrets;
    const real = unmask(req, secrets);
    checkSend(real, neverAttack);
    const res = await sendRaw(real, signal);
    return { status: res.status, statusText: res.statusText, headers: maskResponseHeaders(res.headers), body: scrub(res.body, secrets), ms: res.ms, size: res.size, ...(res.truncated ? { truncated: true } : {}) };
  }

  /** Fuzz: cada valor da lista no lugar dos trechos §…§, 4 de cada vez. */
  fuzz(runId: string, fromId: string, req: TrafficRequest, payloads: string[], neverAttack: string[], onProgress: (p: FuzzProgress) => void): void {
    const secrets = this.find(fromId).secrets;
    const list = [...new Set(payloads)].slice(0, FUZZ_MAX);
    const base = unmask(fillMarks(req), secrets);
    checkSend(base, neverAttack);
    const ctrl = new AbortController();
    this.fuzzes.set(runId, ctrl);
    const rows: FuzzRow[] = [];
    let done = 0;
    let last = 0;
    const report = (finished: boolean, error?: string) => {
      const now = Date.now();
      if (!finished && now - last < 250) return;
      last = now;
      const sorted = [...rows].sort((a, b) => Number(fuzzStrong(b)) - Number(fuzzStrong(a)) || b.flags.length - a.flags.length);
      onProgress({ runId, done, total: list.length, rows: sorted.map((r) => ({ ...r, payload: r.payload })), finished, ...(error ? { error } : {}) });
    };
    void (async () => {
      try {
        const original = await sendRaw(base, ctrl.signal);
        const baseline = { status: original.status, ms: original.ms, body: original.fullBody };
        let next = 0;
        const worker = async () => {
          while (next < list.length && !ctrl.signal.aborted) {
            const payload = list[next++]!;
            const one = unmask(fillMarks(req, payload), secrets);
            try {
              checkSend(one, neverAttack);
              const r = await sendRaw(one, ctrl.signal);
              rows.push({ payload, status: r.status, ms: r.ms, size: r.size, flags: fuzzFlags(payload, { status: r.status, ms: r.ms, body: r.fullBody }, baseline) });
            } catch (err) {
              if (ctrl.signal.aborted) return;
              rows.push({ payload, status: null, ms: 0, size: 0, flags: ["sem resposta"], error: err instanceof Error ? err.message.slice(0, 200) : String(err) });
            }
            done++;
            report(false);
          }
        };
        await Promise.all([worker(), worker(), worker(), worker()]);
        report(true, ctrl.signal.aborted ? "parado" : undefined);
      } catch (err) {
        report(true, ctrl.signal.aborted ? "parado" : err instanceof Error ? err.message : String(err));
      } finally {
        this.fuzzes.delete(runId);
      }
    })();
  }

  stopFuzz(runId: string): void {
    this.fuzzes.get(runId)?.abort();
  }

  private push(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.emit(this.state());
    }, 250);
  }

  private onCdp(wc: WebContents, method: string, p: Record<string, unknown>): void {
    if (!this.recording || !method.startsWith("Network.")) return;
    const id = p.requestId as string | undefined;
    if (!id) return;
    switch (method) {
      case "Network.requestWillBeSent": {
        const rq = p.request as { url: string; method: string; headers: CdpHeaders; postData?: string; hasPostData?: boolean };
        const redirect = p.redirectResponse as { status: number; headers: CdpHeaders; statusText?: string } | undefined;
        const prev = this.byCdp.get(id);
        if (redirect && prev) this.finish(prev, { status: redirect.status, statusText: redirect.statusText ?? "", headers: pairs(redirect.headers) }, p.timestamp as number);
        if (!isLocalUrl(rq.url)) return;
        const request: TrafficRequest = { method: rq.method, url: rq.url, headers: pairs(rq.headers), body: rq.postData ?? "" };
        const extra = this.rawReq.get(id);
        if (extra) (request.headers = extra.headers), this.rawReq.delete(id);
        const s: Stored = {
          entry: { id: `t${++this.seq}`, method: rq.method, url: rq.url, status: null, ms: null, size: null, type: String(p.type ?? "Other"), at: new Date().toISOString() },
          request,
          secrets: maskRequest(request).secrets,
          response: null,
          started: p.timestamp as number,
          cdpId: id,
        };
        this.byCdp.set(id, s);
        this.entries.push(s);
        if (this.entries.length > MAX_ENTRIES) {
          const old = this.entries.shift()!;
          if (this.byCdp.get(old.cdpId) === old) this.byCdp.delete(old.cdpId);
        }
        if (rq.hasPostData && !rq.postData)
          void wc.debugger
            .sendCommand("Network.getRequestPostData", { requestId: id })
            .then((r: { postData: string }) => ((s.request.body = r.postData), (s.secrets = maskRequest(s.request).secrets)))
            .catch(() => undefined);
        this.push();
        return;
      }
      case "Network.requestWillBeSentExtraInfo": {
        // Os cabeçalhos que de fato foram (com Cookie). Pode chegar antes ou depois do requestWillBeSent.
        const headers = pairs(p.headers as CdpHeaders);
        const s = this.byCdp.get(id);
        if (s && s.entry.status === null) {
          s.request.headers = headers;
          s.secrets = maskRequest(s.request).secrets;
        } else if (!s) this.rawReq.set(id, { method: "", url: "", headers, body: "" });
        return;
      }
      case "Network.responseReceived": {
        const s = this.byCdp.get(id);
        const r = p.response as { status: number; statusText: string; headers: CdpHeaders };
        if (s) s.response = { status: r.status, statusText: r.statusText, headers: pairs(r.headers), body: "", ms: 0, size: 0 };
        if (s) s.entry.status = r.status;
        this.push();
        return;
      }
      case "Network.responseReceivedExtraInfo": {
        const s = this.byCdp.get(id);
        if (s?.response) s.response.headers = pairs(p.headers as CdpHeaders);
        return;
      }
      case "Network.loadingFinished": {
        const s = this.byCdp.get(id);
        if (!s) return;
        s.entry.ms = Math.round(((p.timestamp as number) - s.started) * 1000);
        s.entry.size = Math.round((p.encodedDataLength as number) ?? 0);
        if (s.response) (s.response.ms = s.entry.ms), (s.response.size = s.entry.size);
        if (s.response && s.entry.size < 2_000_000 && !/^(Image|Font|Media|Stylesheet)$/.test(s.entry.type))
          void wc.debugger
            .sendCommand("Network.getResponseBody", { requestId: id })
            .then((b: { body: string; base64Encoded: boolean }) => {
              if (!s.response) return;
              // O tamanho do corpo (o do Chromium soma os cabeçalhos): assim compara com o do Reenviar.
              s.response.size = s.entry.size = b.base64Encoded ? Buffer.from(b.body, "base64").length : Buffer.byteLength(b.body);
              s.response.body = b.base64Encoded ? "(conteúdo binário)" : b.body.slice(0, MAX_BODY);
              if (!b.base64Encoded && b.body.length > MAX_BODY) s.response.truncated = true;
            })
            .catch(() => undefined);
        this.byCdp.delete(id);
        this.push();
        return;
      }
      case "Network.loadingFailed": {
        const s = this.byCdp.get(id);
        if (!s) return;
        s.entry.error = String(p.errorText ?? "falhou").slice(0, 200);
        s.entry.ms = Math.round(((p.timestamp as number) - s.started) * 1000);
        this.byCdp.delete(id);
        this.push();
        return;
      }
    }
  }

  private finish(s: Stored, r: { status: number; statusText: string; headers: Array<[string, string]> }, ts: number): void {
    s.entry.status = r.status;
    s.entry.ms = Math.round((ts - s.started) * 1000);
    s.response = { ...r, body: "", ms: s.entry.ms, size: 0 };
    this.byCdp.delete(s.cdpId);
  }
}
