import { randomBytes, randomInt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TelegramIncoming, TelegramStatus } from "../shared/api";
import type { SecretCodec } from "./settings";

// Falar com o time pelo Telegram. O app lê as mensagens do bot da própria pessoa (consulta longa ao api.telegram.org,
// sem servidor nosso e sem endereço público) e só aceita o chat pareado com um código de uso único. O token fica
// cifrado pelo cofre do sistema e nunca volta à tela. Só funciona com o app aberto.

export const TG_API = "https://api.telegram.org";
const TOKEN_RE = /^\d{5,15}:[A-Za-z0-9_-]{30,60}$/;
const USERNAME_RE = /^[A-Za-z0-9_]{5,32}$/;
/** O Telegram aceita 4096 caracteres por mensagem; fica uma folga. */
export const TG_CHUNK = 4000;
const MAX_CHUNKS = 4;
const DETAIL_SHOWN = 3000;
export const PAIR_TTL_MS = 10 * 60_000;
const PAIR_ATTEMPTS = 5;
/** Mensagem mais velha que isto (mandada com o app fechado) não vira pedido: a pessoa confirma mandando de novo. */
export const BACKLOG_MS = 10 * 60_000;
const POLL_TIMEOUT_S = 25;
const TYPING_EVERY_MS = 4_500;

export type TgFetch = (url: string, init: { method: "POST"; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ status: number; json(): Promise<unknown> }>;

interface Owner {
  chatId: number;
  userId: number;
  name: string;
  username?: string;
}

interface Stored {
  secret?: string;
  plain?: boolean;
  bot?: { id: number; username: string; name: string };
  owner?: Owner;
  projectId?: string | null;
  enabled?: boolean;
}

/** Erro da API do Telegram, sem o token. */
export class TelegramError extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
  }
}

/** Um pedido de permissão esperando a resposta pelo Telegram. */
interface PendingAsk {
  runId: string;
  requestId: string;
  messageId: number;
  text: string;
}

export interface TelegramPrompt {
  runId: string;
  requestId: string;
  tool: string;
  detail: string;
  who?: string;
}

export interface TelegramDeps {
  /** Os projetos, na ordem da tela. */
  projects(): Array<{ id: string; name: string }>;
  /** O que está rodando agora. */
  running(): Array<{ name: string; startedAt: string }>;
  /** Para o que o time do projeto está fazendo; devolve quantos pedidos parou. */
  stopProject(projectId: string): number;
  /** Responde a um pedido de permissão (o mesmo caminho da janela e do entalhe). */
  answer(runId: string, requestId: string, allow: boolean, always: boolean): void;
}

export interface TelegramOptions {
  dir: string;
  codec: SecretCodec;
  deps: TelegramDeps;
  /** Uma mensagem do dono para o time (vai para a tela, que manda à Conversa). */
  onIncoming(m: TelegramIncoming): void;
  onStatus?(s: TelegramStatus): void;
  fetch?: TgFetch;
  now?: () => number;
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

/** Corta um texto longo em pedaços que o Telegram aceita, de preferência numa quebra de linha. */
export function chunkText(text: string, size = TG_CHUNK, max = MAX_CHUNKS): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest && out.length < max) {
    if (rest.length <= size) {
      out.push(rest);
      rest = "";
      break;
    }
    const cut = rest.lastIndexOf("\n", size);
    const at = cut > size / 2 ? cut : size;
    out.push(rest.slice(0, at).trimEnd());
    rest = rest.slice(at).trimStart();
  }
  if (rest) out[out.length - 1] = `${out[out.length - 1]!.slice(0, size - 40)}\n\n… (o resto está no Malha)`;
  return out;
}

const HELP = [
  "Mande um pedido como você faria na Conversa do Malha: ele vai para o time do projeto e a resposta volta aqui.",
  "",
  "/projetos lista os projetos · /projeto 2 escolhe o projeto",
  "/status o que está rodando · /parar para o time",
  "/nova começa outra conversa · @nome fala com alguém do time",
  "",
  "O que o agente quiser fazer de importante chega aqui com botões Permitir e Recusar.",
].join("\n");

export class TelegramBridge {
  private file: string;
  private stored: Stored;
  private token: string | null = null;
  private state: TelegramStatus["state"] = "off";
  private error: string | null = null;
  private pairing: { code: string; expiresAt: number; attempts: number } | null = null;
  private loop: AbortController | null = null;
  private offset: number | undefined;
  private readonly fetchFn: TgFetch;
  private readonly now: () => number;
  /** Pedidos que vieram do Telegram: a resposta volta para lá. */
  private runs = new Map<string, { typing: ReturnType<typeof setInterval> }>();
  private asks = new Map<string, PendingAsk>();

  constructor(private readonly opts: TelegramOptions) {
    mkdirSync(opts.dir, { recursive: true });
    this.file = join(opts.dir, "telegram.json");
    this.fetchFn = opts.fetch ?? ((url, init) => fetch(url, init));
    this.now = opts.now ?? Date.now;
    this.stored = this.read();
    this.token = this.unseal();
  }

  // ── guardar ───────────────────────────────────────────────────────────

  private read(): Stored {
    if (!existsSync(this.file)) return {};
    try {
      const raw = JSON.parse(readFileSync(this.file, "utf8")) as Stored;
      return raw && typeof raw === "object" ? raw : {};
    } catch {
      return {};
    }
  }

  private save(): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.stored, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  private unseal(): string | null {
    const s = this.stored;
    if (!s.secret) return null;
    try {
      const buf = Buffer.from(s.secret, "base64");
      const token = s.plain ? buf.toString("utf8") : this.opts.codec.decrypt(buf);
      return TOKEN_RE.test(token) ? token : null;
    } catch {
      return null;
    }
  }

  private seal(token: string): Pick<Stored, "secret" | "plain"> {
    if (this.opts.codec.isAvailable()) return { secret: this.opts.codec.encrypt(token).toString("base64"), plain: undefined };
    return { secret: Buffer.from(token, "utf8").toString("base64"), plain: true };
  }

  // ── estado ────────────────────────────────────────────────────────────

  status(): TelegramStatus {
    const s = this.stored;
    const pairing = this.pairing && this.pairing.expiresAt > this.now() && s.bot ? this.pairing : null;
    return {
      configured: !!this.token && !!s.bot,
      bot: s.bot ? { username: s.bot.username, name: s.bot.name } : null,
      owner: s.owner ? { name: s.owner.name, ...(s.owner.username ? { username: s.owner.username } : {}) } : null,
      pairing: pairing ? { code: pairing.code, expiresAt: new Date(pairing.expiresAt).toISOString(), link: `https://t.me/${s.bot!.username}?start=${pairing.code}` } : null,
      projectId: this.targetProject(),
      enabled: s.enabled !== false,
      state: this.state,
      error: this.error,
      ...(s.plain ? { unencrypted: true } : {}),
    };
  }

  private changed(): void {
    this.opts.onStatus?.(this.status());
  }

  private setState(state: TelegramStatus["state"], error: string | null = null): void {
    if (this.state === state && this.error === error) return;
    this.state = state;
    this.error = error;
    this.changed();
  }

  /** O projeto escolhido; sem escolha (ou se ele sumiu), o primeiro. */
  private targetProject(): string | null {
    const list = this.opts.deps.projects();
    const chosen = this.stored.projectId;
    if (chosen && list.some((p) => p.id === chosen)) return chosen;
    return list[0]?.id ?? null;
  }

  // ── API do Telegram ───────────────────────────────────────────────────

  private async call<T>(method: string, body: Record<string, unknown>, opts: { token?: string; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<T> {
    const token = opts.token ?? this.token;
    if (!token) throw new TelegramError("O bot do Telegram não está configurado.", 0);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 15_000);
    opts.signal?.addEventListener("abort", () => ctl.abort(), { once: true });
    const hide = (s: string) => s.split(token).join("•••");
    try {
      const res = await this.fetchFn(`${TG_API}/bot${token}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: ctl.signal,
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; result?: T; description?: string; error_code?: number } | null;
      if (!data?.ok) throw new TelegramError(hide(String(data?.description ?? `HTTP ${res.status}`)).slice(0, 300), data?.error_code ?? res.status);
      return data.result as T;
    } catch (err) {
      if (err instanceof TelegramError) throw err;
      if (opts.signal?.aborted) throw new TelegramError("parado", -1);
      throw new TelegramError(ctl.signal.aborted ? "O Telegram demorou demais para responder." : `Sem conexão com o Telegram (${hide(err instanceof Error ? err.message : String(err)).slice(0, 200)}).`, -2);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Manda um texto ao dono (cortado em pedaços). Sem dono pareado, não faz nada. */
  async notify(text: string): Promise<void> {
    const owner = this.stored.owner;
    if (!owner || !this.token || !text.trim()) return;
    for (const part of chunkText(text)) {
      await this.call("sendMessage", { chat_id: owner.chatId, text: part, link_preview_options: { is_disabled: true } });
    }
  }

  private reply(chatId: number, text: string): Promise<unknown> {
    return this.call("sendMessage", { chat_id: chatId, text, link_preview_options: { is_disabled: true } }).catch(() => undefined);
  }

  // ── configurar ────────────────────────────────────────────────────────

  /** Liga um bot (o token que o BotFather deu): confere com o Telegram, guarda cifrado e já abre o pareamento. */
  async setToken(raw: string): Promise<TelegramStatus> {
    const token = typeof raw === "string" ? raw.trim() : "";
    if (!TOKEN_RE.test(token)) throw new Error("Isso não parece um token de bot. Ele tem o formato 123456789:AA… e vem do @BotFather.");
    let me: { id: number; is_bot?: boolean; username?: string; first_name?: string };
    try {
      me = await this.call("getMe", {}, { token });
    } catch (err) {
      throw new Error(err instanceof TelegramError && (err.code === 401 || err.code === 404) ? "O Telegram não reconheceu este token. Copie de novo do @BotFather." : (err as Error).message);
    }
    if (!me.is_bot || !me.username || !USERNAME_RE.test(me.username)) throw new Error("Este token não é de um bot.");
    // Um bot com webhook não entrega mensagens por consulta: o app passa a ler, e as mensagens antigas ficam de fora.
    await this.call("deleteWebhook", { drop_pending_updates: true }, { token }).catch(() => undefined);
    this.stop();
    const sameBot = this.stored.bot?.id === me.id;
    this.stored = {
      ...this.stored,
      ...this.seal(token),
      bot: { id: me.id, username: me.username, name: (me.first_name ?? me.username).slice(0, 64) },
      // Outro bot: o pareamento antigo não vale
      ...(sameBot ? {} : { owner: undefined }),
      enabled: true,
    };
    this.token = token;
    this.save();
    this.offset = undefined;
    if (!this.stored.owner) this.newPairing();
    this.start();
    return this.status();
  }

  private newPairing(): void {
    this.pairing = { code: String(randomInt(0, 1_000_000)).padStart(6, "0"), expiresAt: this.now() + PAIR_TTL_MS, attempts: 0 };
  }

  /** Um código novo para parear (vale 10 minutos). Parear de novo troca quem fala com o bot. */
  pair(): TelegramStatus {
    if (!this.token || !this.stored.bot) throw new Error("Ligue um bot primeiro.");
    this.newPairing();
    this.changed();
    return this.status();
  }

  unpair(): TelegramStatus {
    const owner = this.stored.owner;
    this.stored = { ...this.stored, owner: undefined };
    this.save();
    if (owner && this.token) void this.reply(owner.chatId, "O Malha deixou de atender este chat. Para voltar, pareie de novo pelo app.");
    this.clearRuns();
    this.newPairing();
    this.changed();
    return this.status();
  }

  remove(): TelegramStatus {
    this.stop();
    this.stored = {};
    this.token = null;
    this.pairing = null;
    this.save();
    this.setState("off");
    this.changed();
    return this.status();
  }

  setEnabled(on: boolean): TelegramStatus {
    this.stored = { ...this.stored, enabled: on === true };
    this.save();
    if (on) this.start();
    else this.stop();
    this.changed();
    return this.status();
  }

  setProject(projectId: string): TelegramStatus {
    if (!this.opts.deps.projects().some((p) => p.id === projectId)) throw new Error("projeto não encontrado");
    this.stored = { ...this.stored, projectId };
    this.save();
    this.changed();
    return this.status();
  }

  // ── ler as mensagens ──────────────────────────────────────────────────

  start(): void {
    if (this.loop || !this.token || !this.stored.bot || this.stored.enabled === false) return;
    const ctl = new AbortController();
    this.loop = ctl;
    this.setState("connecting");
    void this.poll(ctl.signal);
  }

  stop(): void {
    this.loop?.abort();
    this.loop = null;
    this.clearRuns();
    if (this.state !== "off") this.setState("off");
  }

  private async poll(signal: AbortSignal): Promise<void> {
    let backoff = 1_000;
    while (!signal.aborted) {
      try {
        const updates = await this.call<Array<Record<string, unknown>>>(
          "getUpdates",
          { ...(this.offset !== undefined ? { offset: this.offset } : {}), timeout: POLL_TIMEOUT_S, allowed_updates: ["message", "callback_query"] },
          { signal, timeoutMs: (POLL_TIMEOUT_S + 10) * 1000 },
        );
        if (signal.aborted) break;
        this.setState("online");
        backoff = 1_000;
        for (const u of Array.isArray(updates) ? updates : []) {
          if (typeof u["update_id"] === "number") this.offset = u["update_id"] + 1;
          await this.handleUpdate(u).catch((err) => console.error("[malha] telegram:", err instanceof Error ? err.message : err));
        }
      } catch (err) {
        if (signal.aborted) break;
        const e = err instanceof TelegramError ? err : new TelegramError(String(err), -2);
        if (e.code === 401 || e.code === 404) {
          this.setState("error", "O Telegram recusou o token deste bot (ele foi trocado ou apagado no @BotFather). Ligue o bot de novo.");
          this.loop = null;
          return;
        }
        this.setState("error", e.code === 409 ? "Outro programa está lendo as mensagens deste bot. Feche o outro (ou use outro bot) e o Malha volta a ler sozinho." : e.message);
        await sleep(e.code === 409 ? 30_000 : backoff, signal);
        backoff = Math.min(backoff * 2, 30_000);
      }
    }
  }

  /** Uma atualização do Telegram (pública para os testes). */
  async handleUpdate(u: Record<string, unknown>): Promise<void> {
    if (u["callback_query"]) return this.handleCallback(u["callback_query"] as Record<string, any>);
    const msg = u["message"] as Record<string, any> | undefined;
    if (!msg || msg["chat"]?.["type"] !== "private" || typeof msg["from"]?.["id"] !== "number") return;
    const chatId = msg["chat"]["id"] as number;
    const from = msg["from"] as { id: number; first_name?: string; username?: string; is_bot?: boolean };
    if (from.is_bot) return;
    const text = typeof msg["text"] === "string" ? (msg["text"] as string) : typeof msg["caption"] === "string" ? (msg["caption"] as string) : "";
    const owner = this.stored.owner;

    if (!owner) {
      // Só o código certo, dentro do prazo, pareia. Quem não sabe o código não recebe resposta nenhuma.
      const m = /^\/start(?:@\w+)?\s+(\d{6})\s*$/.exec(text.trim());
      const p = this.pairing;
      if (!m || !p || p.expiresAt <= this.now()) return;
      if (m[1] !== p.code) {
        p.attempts++;
        if (p.attempts >= PAIR_ATTEMPTS) {
          this.pairing = null;
          this.changed();
        }
        return void this.reply(chatId, "Código errado.");
      }
      this.stored = { ...this.stored, owner: { chatId, userId: from.id, name: (from.first_name ?? from.username ?? "você").slice(0, 64), ...(from.username ? { username: from.username.slice(0, 32) } : {}) } };
      this.pairing = null;
      this.save();
      this.changed();
      const project = this.opts.deps.projects().find((x) => x.id === this.targetProject());
      return void this.reply(chatId, `Pronto, ${this.stored.owner!.name}! Agora este chat fala com o time do Malha${project ? ` (projeto ${project.name})` : ""}.\n\n${HELP}`);
    }

    // Só o dono, no chat pareado.
    if (chatId !== owner.chatId || from.id !== owner.userId) return;
    const date = typeof msg["date"] === "number" ? (msg["date"] as number) * 1000 : this.now();
    if (this.now() - date > BACKLOG_MS) {
      const quote = text.length > 80 ? `${text.slice(0, 80)}…` : text;
      return void this.reply(chatId, `Recebi ${quote ? `“${quote}”` : "uma mensagem"} enquanto o Malha estava fechado. Se ainda quiser, mande de novo.`);
    }
    if (!text.trim()) return void this.reply(chatId, "Por enquanto eu só entendo texto.");
    await this.handleOwnerText(chatId, text.trim(), !!(msg["forward_origin"] || msg["forward_date"]));
  }

  private async handleOwnerText(chatId: number, text: string, forwarded: boolean): Promise<void> {
    const cmd = forwarded ? null : /^\/(\w+)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(text);
    const projects = this.opts.deps.projects();
    const target = this.targetProject();
    if (cmd) {
      const [, name, arg = ""] = cmd;
      switch (name!.toLowerCase()) {
        case "start":
        case "ajuda":
        case "help":
          return void this.reply(chatId, HELP);
        case "projetos": {
          if (!projects.length) return void this.reply(chatId, "Nenhum projeto no Malha ainda. Crie um no app.");
          return void this.reply(chatId, projects.map((p, i) => `${i + 1}. ${p.name}${p.id === target ? "  ← atual" : ""}`).join("\n") + "\n\nPara trocar: /projeto 2");
        }
        case "projeto": {
          const n = Number(arg.trim());
          const p = Number.isInteger(n) ? projects[n - 1] : projects.find((x) => x.name.toLowerCase() === arg.trim().toLowerCase());
          if (!p) return void this.reply(chatId, "Não achei esse projeto. Veja a lista com /projetos.");
          this.stored = { ...this.stored, projectId: p.id };
          this.save();
          this.changed();
          return void this.reply(chatId, `Agora os pedidos vão para o projeto ${p.name}.`);
        }
        case "status": {
          const list = this.opts.deps.running();
          if (!list.length) return void this.reply(chatId, "Nada rodando agora.");
          const mins = (iso: string) => Math.max(0, Math.round((this.now() - Date.parse(iso)) / 60_000));
          return void this.reply(chatId, list.map((r) => `• ${r.name} (há ${mins(r.startedAt)} min)`).join("\n"));
        }
        case "parar":
        case "para": {
          const n = target ? this.opts.deps.stopProject(target) : 0;
          return void this.reply(chatId, n ? "Pedi para o time parar." : "O time deste projeto não está trabalhando agora.");
        }
        case "nova":
          if (!target) return void this.reply(chatId, "Nenhum projeto no Malha ainda. Crie um no app.");
          this.opts.onIncoming({ text: "", projectId: target, forwarded: false, command: "nova" });
          return;
        default:
          return void this.reply(chatId, `Não conheço esse comando.\n\n${HELP}`);
      }
    }
    if (!target) return void this.reply(chatId, "Nenhum projeto no Malha ainda. Crie um no app.");
    void this.call("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => undefined);
    this.opts.onIncoming({ text, projectId: target, forwarded });
  }

  // ── pedidos e permissões ──────────────────────────────────────────────

  /** Um pedido que veio do Telegram começou: mostra "digitando…" até a resposta. */
  trackRun(runId: string): void {
    const owner = this.stored.owner;
    if (!owner || this.runs.has(runId)) return;
    const typing = setInterval(() => void this.call("sendChatAction", { chat_id: owner.chatId, action: "typing" }).catch(() => undefined), TYPING_EVERY_MS);
    typing.unref?.();
    this.runs.set(runId, { typing });
  }

  isTracked(runId: string): boolean {
    return this.runs.has(runId);
  }

  /** O pedido terminou: a resposta vai para o Telegram. */
  async runDone(runId: string, r: { text: string; status: string; costUsd: number; files?: number }): Promise<void> {
    const run = this.runs.get(runId);
    if (!run) return;
    clearInterval(run.typing);
    this.runs.delete(runId);
    for (const [token, ask] of this.asks) if (ask.runId === runId) this.asks.delete(token);
    const foot =
      r.status === "completed"
        ? `— pronto${r.costUsd > 0 ? ` · US$ ${r.costUsd.toFixed(2)}` : ""}${r.files ? ` · ${r.files} arquivo(s) no app` : ""}`
        : r.status === "cancelled"
          ? "— parado"
          : "— não terminou: veja o motivo no Malha";
    await this.notify(`${r.text.trim() || "(sem texto na resposta)"}\n\n${foot}`).catch(() => undefined);
  }

  /** Pedido de permissão de um pedido que veio do Telegram: chega com botões. */
  async ask(p: TelegramPrompt): Promise<void> {
    const owner = this.stored.owner;
    if (!owner || !this.runs.has(p.runId)) return;
    const token = randomBytes(6).toString("base64url");
    const detail = p.detail.length > DETAIL_SHOWN ? `${p.detail.slice(0, DETAIL_SHOWN)}\n… (veja inteiro no Malha)` : p.detail;
    const text = `${p.who ? `${p.who} quer` : "O time quer"} usar: ${p.tool}\n\n${detail}`;
    const sent = await this.call<{ message_id: number }>("sendMessage", {
      chat_id: owner.chatId,
      text,
      link_preview_options: { is_disabled: true },
      reply_markup: {
        inline_keyboard: [
          [
            { text: "Permitir", callback_data: `p:${token}:y` },
            { text: "Recusar", callback_data: `p:${token}:n` },
          ],
          [{ text: "Permitir sempre neste pedido", callback_data: `p:${token}:a` }],
        ],
      },
    }).catch(() => null);
    if (sent) this.asks.set(token, { runId: p.runId, requestId: p.requestId, messageId: sent.message_id, text });
  }

  /** O pedido foi respondido (no app, no entalhe ou aqui): os botões somem. */
  resolved(requestId: string): void {
    const owner = this.stored.owner;
    for (const [token, ask] of this.asks) {
      if (ask.requestId !== requestId) continue;
      this.asks.delete(token);
      if (owner) void this.call("editMessageText", { chat_id: owner.chatId, message_id: ask.messageId, text: `${ask.text}\n\n— respondido no Malha` }).catch(() => undefined);
    }
  }

  private async handleCallback(cq: Record<string, any>): Promise<void> {
    const owner = this.stored.owner;
    const id = String(cq["id"] ?? "");
    const ok = owner && cq["from"]?.["id"] === owner.userId && cq["message"]?.["chat"]?.["id"] === owner.chatId;
    const m = /^p:([A-Za-z0-9_-]{8}):([yna])$/.exec(String(cq["data"] ?? ""));
    const ask = ok && m ? this.asks.get(m[1]!) : undefined;
    if (!ask || !m) return void this.call("answerCallbackQuery", { callback_query_id: id, text: "Este pedido já foi respondido." }).catch(() => undefined);
    this.asks.delete(m[1]!);
    const allow = m[2] !== "n";
    let label = allow ? (m[2] === "a" ? "Permitido (e nas próximas vezes iguais deste pedido)" : "Permitido") : "Recusado";
    try {
      this.opts.deps.answer(ask.runId, ask.requestId, allow, m[2] === "a");
    } catch {
      label = "Já tinha sido respondido";
    }
    await this.call("answerCallbackQuery", { callback_query_id: id, text: label }).catch(() => undefined);
    await this.call("editMessageText", { chat_id: owner!.chatId, message_id: ask.messageId, text: `${ask.text}\n\n— ${label}` }).catch(() => undefined);
  }

  private clearRuns(): void {
    for (const r of this.runs.values()) clearInterval(r.typing);
    this.runs.clear();
    this.asks.clear();
  }
}
