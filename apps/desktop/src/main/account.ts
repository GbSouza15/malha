import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseGraph } from "@malha/graph-schema";
import { checkManifest, type ActionManifest } from "@malha/actions";
import type { AccountResult, AccountStatus, CatalogEntry, RemoteTemplate } from "../shared/api";
import { ApiError, ServerApi } from "./server-api";
import type { SecretCodec } from "./settings";
import { checkFeedUrl } from "./update-config";

// A conta no servidor do catálogo (opcional): serve só para publicar e tirar as suas Ações do catálogo da comunidade.
// Ler o catálogo não precisa de conta. O token de sessão fica cifrado pelo sistema e NUNCA sai do processo principal.

export interface AccountConfig {
  apiUrl: string;
}

export interface ConfigSources {
  /** Valor gravado no build (a única fonte no app instalado). */
  build: { apiUrl?: string };
  /** Variável de ambiente: SÓ vale em desenvolvimento. O app instalado ignora, senão um atalho com variável apontaria o app para outro servidor. */
  runtime: { apiUrl?: string };
  packaged: boolean;
}

export function resolveAccountConfig(src: ConfigSources): { config: AccountConfig | null; problem?: string } {
  const apiUrl = (src.packaged ? src.build.apiUrl : (src.runtime.apiUrl ?? src.build.apiUrl))?.trim();
  if (!apiUrl) return { config: null };
  const url = checkFeedUrl(apiUrl);
  if (!url.ok) return { config: null, problem: `endereço do servidor do catálogo recusado: ${url.reason}` };
  return { config: { apiUrl: url.url } };
}

interface Session {
  token: string;
  email: string;
}

const UNCONFIGURED: AccountStatus = { configured: false, signedIn: false, email: null, server: null };

export interface AccountOptions {
  dir: string;
  codec: SecretCodec;
  config: AccountConfig | null;
  fetchFn?: typeof fetch;
  onChange?: (status: AccountStatus) => void;
}

/** Uma entrada do catálogo como o servidor manda, conferida campo a campo (o resto é ignorado). */
export function catalogEntryOf(raw: unknown): CatalogEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const str = (k: string, max: number) => (typeof o[k] === "string" ? (o[k] as string).slice(0, max) : null);
  const id = str("id", 40);
  const name = str("name", 60);
  const version = str("version", 20);
  if (!id || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(id) || !name || !version) return null;
  return {
    id,
    name,
    description: str("description", 500) ?? "",
    version,
    author: str("author", 80),
    sends: o["sends"] === true,
    hosts: Array.isArray(o["hosts"]) ? o["hosts"].filter((h): h is string => typeof h === "string").slice(0, 5) : [],
    installs: typeof o["installs"] === "number" && Number.isFinite(o["installs"]) ? o["installs"] : 0,
    verified: o["verified"] === true,
    updatedAt: str("updatedAt", 40) ?? "",
    ...(typeof o["hidden"] === "boolean" ? { hidden: o["hidden"] } : {}),
  };
}

export class Account {
  private session: Session | null = null;
  private readonly api: ServerApi | null;

  constructor(private readonly o: AccountOptions) {
    this.api = o.config ? new ServerApi(o.config.apiUrl, o.fetchFn) : null;
    if (o.config) {
      mkdirSync(o.dir, { recursive: true });
      this.session = this.readSession();
    }
    // Sobra das versões com licença paga: não serve mais para nada.
    rmSync(join(o.dir, "license.txt"), { force: true });
  }

  private get sessionFile() {
    return join(this.o.dir, "account.bin");
  }

  private writeAtomic(file: string, data: string | Buffer) {
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, data);
    renameSync(tmp, file);
  }

  private readSession(): Session | null {
    try {
      const raw = JSON.parse(this.o.codec.decrypt(readFileSync(this.sessionFile))) as Partial<Session>;
      return typeof raw.token === "string" && typeof raw.email === "string" ? { token: raw.token, email: raw.email } : null;
    } catch {
      return null; // sem arquivo, ou não decifra (outro usuário/máquina): sem sessão
    }
  }

  private saveSession(s: Session) {
    this.session = s;
    // Sem cofre do sistema não gravamos o token em texto puro: a sessão vale só até fechar o app.
    if (this.o.codec.isAvailable()) this.writeAtomic(this.sessionFile, this.o.codec.encrypt(JSON.stringify(s)));
  }

  private clearSession() {
    this.session = null;
    rmSync(this.sessionFile, { force: true });
  }

  private emit() {
    this.o.onChange?.(this.status());
  }

  status(): AccountStatus {
    const cfg = this.o.config;
    if (!cfg) return UNCONFIGURED;
    return { configured: true, signedIn: this.session !== null, email: this.session?.email ?? null, server: new URL(cfg.apiUrl).host };
  }

  // ── conta ─────────────────────────────────────────────────────────────

  private async authenticate(kind: "signup" | "login", email: string, password: string): Promise<AccountResult> {
    if (!this.api) return { ok: false, message: "Este app não está ligado a um servidor de catálogo." };
    if (typeof email !== "string" || typeof password !== "string") return { ok: false, message: "Informe e-mail e senha." };
    try {
      const { body } = await this.api.request<{ token: string; user: { email: string } }>("POST", `/v1/auth/${kind}`, { body: { email, password } });
      this.saveSession({ token: body.token, email: body.user.email });
    } catch (err) {
      return { ok: false, message: this.describe(err) };
    }
    this.emit();
    return { ok: true, status: this.status() };
  }

  signup(email: string, password: string) {
    return this.authenticate("signup", email, password);
  }

  login(email: string, password: string) {
    return this.authenticate("login", email, password);
  }

  async logout(): Promise<AccountStatus> {
    const token = this.session?.token;
    this.clearSession();
    if (token && this.api) await this.api.request("POST", "/v1/auth/logout", { token }).catch(() => undefined);
    this.emit();
    return this.status();
  }

  private describe(err: unknown): string {
    if (!(err instanceof ApiError)) return err instanceof Error ? err.message : String(err);
    if (err.status === 401 && this.session && err.code === "unauthorized") {
      this.clearSession(); // o servidor não reconhece mais o token (vencido ou encerrado em outro lugar)
      this.emit();
      return "Sua sessão expirou. Entre de novo.";
    }
    if (err.status === 422 && Array.isArray(err.extra["issues"])) return `${err.message} (${(err.extra["issues"] as unknown[]).slice(0, 3).join("; ")})`;
    return err.message;
  }

  // ── catálogo de Ações ─────────────────────────────────────────────────
  // Ler não precisa de conta; publicar, sim. Tudo o que vem do servidor é conferido de novo aqui (@malha/actions):
  // o app nunca confia que o servidor já validou.

  private needApi(): ServerApi {
    if (!this.api) throw new Error("Este app não está ligado a um servidor de catálogo (MALHA_API_URL no build).");
    return this.api;
  }
  private needSession(): { api: ServerApi; token: string } {
    const api = this.needApi();
    if (!this.session) throw new Error("Entre na sua conta para publicar no catálogo.");
    return { api, token: this.session.token };
  }
  private fail(err: unknown): never {
    throw new Error(this.describe(err));
  }

  async catalogList(query: string, page = 0): Promise<CatalogEntry[]> {
    const api = this.needApi();
    try {
      const { body } = await api.request<{ actions: unknown[] }>("GET", `/v1/actions?q=${encodeURIComponent(query.slice(0, 100))}&page=${Math.max(0, Math.floor(page))}`);
      return (Array.isArray(body.actions) ? body.actions : []).flatMap((e) => {
        const entry = catalogEntryOf(e);
        return entry ? [entry] : [];
      });
    } catch (err) {
      this.fail(err);
    }
  }

  async catalogGet(id: string): Promise<{ entry: CatalogEntry; manifest: ActionManifest }> {
    const api = this.needApi();
    let body: { action: unknown; manifest: unknown };
    try {
      body = (await api.request<{ action: unknown; manifest: unknown }>("GET", `/v1/actions/${encodeURIComponent(id)}`)).body;
    } catch (err) {
      this.fail(err);
    }
    const entry = catalogEntryOf(body.action);
    let manifest: ActionManifest;
    try {
      manifest = checkManifest(body.manifest);
    } catch (err) {
      throw new Error(`A Ação do catálogo não passou na conferência do app: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!entry || entry.id !== manifest.id || entry.version !== manifest.version) throw new Error("O catálogo devolveu uma Ação diferente da pedida.");
    // O resumo que a tela mostra vem da própria definição (o que vai ser instalado), não do que o servidor diz
    return { entry: { ...entry, name: manifest.name, description: manifest.description, sends: manifest.sends, hosts: manifest.hosts, author: manifest.author ?? null }, manifest };
  }

  /** Só a contagem; falhar não atrapalha quem instalou. */
  async catalogCountInstall(id: string): Promise<void> {
    if (!this.api) return;
    await this.api.request("POST", `/v1/actions/${encodeURIComponent(id)}/install`).catch(() => undefined);
  }

  async catalogPublish(manifest: ActionManifest): Promise<CatalogEntry> {
    const { api, token } = this.needSession();
    try {
      const { body } = await api.request<{ action: unknown }>("POST", "/v1/actions", { token, body: { manifest } });
      const entry = catalogEntryOf(body.action);
      if (!entry) throw new Error("Resposta inesperada do servidor.");
      return entry;
    } catch (err) {
      this.fail(err);
    }
  }

  async catalogUnpublish(id: string): Promise<void> {
    const { api, token } = this.needSession();
    try {
      await api.request("DELETE", `/v1/actions/${encodeURIComponent(id)}`, { token });
    } catch (err) {
      this.fail(err);
    }
  }

  async catalogMine(): Promise<CatalogEntry[]> {
    if (!this.api || !this.session) return [];
    try {
      const { body } = await this.api.request<{ actions: unknown[] }>("GET", "/v1/me/actions", { token: this.session.token });
      return (Array.isArray(body.actions) ? body.actions : []).flatMap((e) => {
        const entry = catalogEntryOf(e);
        return entry ? [entry] : [];
      });
    } catch (err) {
      this.fail(err);
    }
  }

  // ── modelos ───────────────────────────────────────────────────────────

  async remoteTemplates(): Promise<RemoteTemplate[]> {
    if (!this.api) return [];
    try {
      const { body } = await this.api.request<{ templates: RemoteTemplate[] }>("GET", "/v1/templates");
      const out: RemoteTemplate[] = [];
      for (const t of Array.isArray(body.templates) ? body.templates : []) {
        try {
          if (typeof t.id === "string" && typeof t.title === "string" && typeof t.summary === "string") {
            out.push({ id: t.id, title: t.title, summary: t.summary, category: String(t.category), usesAi: Boolean(t.usesAi), graph: parseGraph(t.graph) });
          }
        } catch {
          // modelo com formato inesperado (servidor mais novo que o app): ignora só ele
        }
      }
      return out;
    } catch {
      return [];
    }
  }
}
