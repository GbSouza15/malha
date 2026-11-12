import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseGraph } from "@malha/graph-schema";
import { effectiveLimits, verifyLicense, type LicenseCheck } from "@malha/license";
import type {
  AccountResult,
  AccountStatus,
  CloudFailure,
  CloudListResult,
  CloudOpenResult,
  CloudSaveResult,
  RemoteTemplate,
} from "../shared/api";
import { ApiError, ServerApi } from "./server-api";
import type { SecretCodec } from "./settings";
import { checkFeedUrl } from "./update-config";

// Conta, licença e nuvem. O token de sessão fica cifrado pelo sistema e NUNCA sai do processo principal;
// a licença (assinada pelo servidor) fica em disco em claro, porque adulterá-la quebra a assinatura.

export interface AccountConfig {
  apiUrl: string;
  /** Chave pública das licenças (SPKI DER em base64), embutida no build. */
  publicKey: string;
}

export interface ConfigSources {
  /** Valores gravados no build (a única fonte no app instalado). */
  build: { apiUrl?: string; publicKey?: string };
  /** Variáveis de ambiente: SÓ valem em desenvolvimento. O app instalado ignora, senão um atalho com variável apontaria o app para outro servidor. */
  runtime: { apiUrl?: string; publicKey?: string };
  packaged: boolean;
}

export function resolveAccountConfig(src: ConfigSources): { config: AccountConfig | null; problem?: string } {
  const apiUrl = (src.packaged ? src.build.apiUrl : (src.runtime.apiUrl ?? src.build.apiUrl))?.trim();
  const publicKey = (src.packaged ? src.build.publicKey : (src.runtime.publicKey ?? src.build.publicKey))?.trim();
  if (!apiUrl && !publicKey) return { config: null };
  if (!apiUrl || !publicKey) return { config: null, problem: "servidor Malha incompleto: é preciso configurar o endereço E a chave pública das licenças" };
  const url = checkFeedUrl(apiUrl);
  if (!url.ok) return { config: null, problem: `endereço do servidor Malha recusado: ${url.reason}` };
  return { config: { apiUrl: url.url, publicKey } };
}

interface Session {
  token: string;
  email: string;
}

const REFRESH_EVERY_MS = 6 * 3_600_000;

const UNCONFIGURED: AccountStatus = {
  configured: false,
  signedIn: false,
  email: null,
  plan: null,
  limits: null,
  license: "none",
  licenseExpiresAt: null,
  server: null,
};

export interface AccountOptions {
  dir: string;
  codec: SecretCodec;
  config: AccountConfig | null;
  fetchFn?: typeof fetch;
  now?: () => number;
  onChange?: (status: AccountStatus) => void;
}

export class Account {
  private session: Session | null = null;
  private licenseToken: string | null = null;
  private readonly api: ServerApi | null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly now: () => number;

  constructor(private readonly o: AccountOptions) {
    this.now = o.now ?? Date.now;
    this.api = o.config ? new ServerApi(o.config.apiUrl, o.fetchFn) : null;
    if (o.config) {
      mkdirSync(o.dir, { recursive: true });
      this.session = this.readSession();
      this.licenseToken = this.session ? this.readLicense() : null;
    }
  }

  private get sessionFile() {
    return join(this.o.dir, "account.bin");
  }
  private get licenseFile() {
    return join(this.o.dir, "license.txt");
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

  private readLicense(): string | null {
    try {
      return readFileSync(this.licenseFile, "utf8").trim() || null;
    } catch {
      return null;
    }
  }

  private saveSession(s: Session) {
    this.session = s;
    // Sem cofre do sistema não gravamos o token em texto puro: a sessão vale só até fechar o app.
    if (this.o.codec.isAvailable()) this.writeAtomic(this.sessionFile, this.o.codec.encrypt(JSON.stringify(s)));
  }

  private clearSession() {
    this.session = null;
    this.licenseToken = null;
    rmSync(this.sessionFile, { force: true });
    rmSync(this.licenseFile, { force: true });
  }

  private emit() {
    this.o.onChange?.(this.status());
  }

  // ── estado ────────────────────────────────────────────────────────────

  private check(): LicenseCheck | null {
    if (!this.o.config || !this.session || !this.licenseToken) return null;
    const res = verifyLicense(this.licenseToken, this.o.config.publicKey, this.now());
    // Licença de outra conta copiada para cá não vale.
    if (res.payload && res.payload.email !== this.session.email) return { ok: false, reason: "invalid" };
    return res;
  }

  status(): AccountStatus {
    const cfg = this.o.config;
    if (!cfg) return UNCONFIGURED;
    const check = this.check();
    const valid = check?.ok ? check.payload : null;
    const license = !this.session || !this.licenseToken || !check ? "none" : check.ok ? "valid" : check.reason === "expired" ? "expired" : "invalid";
    return {
      configured: true,
      signedIn: this.session !== null,
      email: this.session?.email ?? null,
      plan: valid ? { id: valid.plan, name: valid.planName } : { id: "free", name: "Gratuito" },
      limits: effectiveLimits(check),
      license,
      licenseExpiresAt: check?.payload ? new Date(check.payload.exp * 1000).toISOString() : null,
      server: new URL(cfg.apiUrl).host,
    };
  }

  /** Limites que valem agora para executar pipelines. null = sem limites (app local, sem servidor). */
  limits() {
    return this.o.config ? this.status().limits : null;
  }

  // ── conta ─────────────────────────────────────────────────────────────

  private async authenticate(kind: "signup" | "login", email: string, password: string): Promise<AccountResult> {
    if (!this.api) return { ok: false, message: "Este app não está ligado a um servidor Malha." };
    if (typeof email !== "string" || typeof password !== "string") return { ok: false, message: "Informe e-mail e senha." };
    try {
      const { body } = await this.api.request<{ token: string; user: { email: string } }>("POST", `/v1/auth/${kind}`, { body: { email, password } });
      this.saveSession({ token: body.token, email: body.user.email });
      this.licenseToken = null;
    } catch (err) {
      return { ok: false, message: this.describe(err).message };
    }
    const lic = await this.refreshLicense();
    // Entrou mesmo que a licença não tenha vindo: o usuário segue no plano gratuito até conseguir renovar.
    return lic.ok ? lic : { ok: true, status: this.status() };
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

  async refreshLicense(): Promise<AccountResult> {
    if (!this.api || !this.o.config || !this.session) return { ok: false, message: "Entre na sua conta primeiro." };
    try {
      const { body } = await this.api.request<{ license: string }>("GET", "/v1/license", { token: this.session.token });
      const res = verifyLicense(body.license, this.o.config.publicKey, this.now());
      if (!res.ok) {
        return { ok: false, message: "A licença recebida do servidor não confere com a chave deste app (assinatura inválida). Procure o suporte." };
      }
      if (res.payload.email !== this.session.email) return { ok: false, message: "A licença recebida é de outra conta." };
      this.licenseToken = body.license;
      this.writeAtomic(this.licenseFile, body.license);
      this.emit();
      return { ok: true, status: this.status() };
    } catch (err) {
      return { ok: false, message: this.describe(err).message };
    }
  }

  /** Renova a licença ao abrir o app e a cada 6 horas; falhas (offline) são silenciosas: a licença guardada continua valendo até vencer. */
  start(): void {
    if (!this.session) return;
    void this.refreshLicense();
    this.timer = setInterval(() => void this.refreshLicense(), REFRESH_EVERY_MS);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  // ── nuvem ─────────────────────────────────────────────────────────────

  private describe(err: unknown): { code: CloudFailure; message: string; currentVersion?: number } {
    if (!(err instanceof ApiError)) return { code: "other", message: err instanceof Error ? err.message : String(err) };
    if (err.code === "network") return { code: "network", message: err.message };
    if (err.status === 401 && this.session && err.code === "unauthorized") {
      this.clearSession(); // o servidor não reconhece mais o token (vencido ou encerrado em outro lugar)
      this.emit();
      return { code: "auth", message: "Sua sessão expirou. Entre de novo." };
    }
    if (err.status === 401) return { code: "auth", message: err.message };
    if (err.status === 409) return { code: "conflict", message: err.message, currentVersion: typeof err.extra["currentVersion"] === "number" ? err.extra["currentVersion"] : undefined };
    if (err.status === 403 && err.code === "plan_limit") return { code: "plan_limit", message: `${err.message} Veja a sua conta para mudar de plano.` };
    if (err.status === 404) return { code: "not_found", message: err.message };
    if (err.status === 422) {
      const issues = Array.isArray(err.extra["issues"]) ? ` (${(err.extra["issues"] as unknown[]).slice(0, 3).join("; ")})` : "";
      return { code: "invalid", message: `${err.message}${issues}` };
    }
    return { code: "other", message: err.message };
  }

  private authed(): { api: ServerApi; token: string } | { error: { ok: false; code: CloudFailure; message: string } } {
    if (!this.api) return { error: { ok: false, code: "other", message: "Este app não está ligado a um servidor Malha." } };
    if (!this.session) return { error: { ok: false, code: "auth", message: "Entre na sua conta para usar a nuvem." } };
    return { api: this.api, token: this.session.token };
  }

  async cloudList(): Promise<CloudListResult> {
    const a = this.authed();
    if ("error" in a) return a.error;
    try {
      const { body } = await a.api.request<{ graphs: Array<{ id: string; name: string; version: number; updatedAt: string }>; quota: { used: number; max: number } }>("GET", "/v1/graphs", { token: a.token });
      return { ok: true, graphs: body.graphs, quota: body.quota };
    } catch (err) {
      return { ok: false, ...this.describe(err) };
    }
  }

  async cloudOpen(id: string): Promise<CloudOpenResult> {
    const a = this.authed();
    if ("error" in a) return a.error;
    try {
      const { body } = await a.api.request<{ id: string; version: number; graph: unknown }>("GET", `/v1/graphs/${encodeURIComponent(id)}`, { token: a.token });
      parseGraph(body.graph); // o que veio da rede é validado antes de chegar ao editor
      return { ok: true, id: body.id, version: body.version, graph: body.graph };
    } catch (err) {
      if (err instanceof ApiError) return { ok: false, ...this.describe(err) };
      return { ok: false, code: "invalid", message: "O pipeline recebido da nuvem é inválido." };
    }
  }

  async cloudSave(args: { id?: string; version?: number; graph: unknown; overwrite?: boolean }): Promise<CloudSaveResult> {
    const a = this.authed();
    if ("error" in a) return a.error;
    try {
      if (!args.id) {
        const { body } = await a.api.request<{ id: string; version: number }>("POST", "/v1/graphs", { token: a.token, body: { graph: args.graph } });
        return { ok: true, id: body.id, version: body.version };
      }
      const put = async (version: number) =>
        (await a.api.request<{ id: string; version: number }>("PUT", `/v1/graphs/${encodeURIComponent(args.id!)}`, { token: a.token, body: { graph: args.graph }, headers: { "If-Match": `"${version}"` } })).body;
      try {
        const body = await put(args.version ?? 0);
        return { ok: true, id: body.id, version: body.version };
      } catch (err) {
        // "Gravar por cima": o usuário viu o conflito e decidiu que a versão dele vence.
        if (!(args.overwrite && err instanceof ApiError && err.status === 409 && typeof err.extra["currentVersion"] === "number")) throw err;
        const body = await put(err.extra["currentVersion"]);
        return { ok: true, id: body.id, version: body.version };
      }
    } catch (err) {
      return { ok: false, ...this.describe(err) };
    }
  }

  async cloudRemove(id: string): Promise<{ ok: true } | { ok: false; code: CloudFailure; message: string }> {
    const a = this.authed();
    if ("error" in a) return a.error;
    try {
      await a.api.request("DELETE", `/v1/graphs/${encodeURIComponent(id)}`, { token: a.token });
      return { ok: true };
    } catch (err) {
      return { ok: false, ...this.describe(err) };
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
