import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Look, Provider, PublicSettings, SettingsPatch, ZapIgnored, ZapProjectPatch, ZapProjectSettings } from "../shared/api";

// Configurações do usuário no processo principal. O que não é segredo fica em `settings.json`; a API key
// do usuário fica em `secrets.bin`, CIFRADA pelo sistema (DPAPI no Windows, via safeStorage do Electron).
// A chave nunca é devolvida à interface (só um indício com os 4 últimos caracteres) e nunca vai ao servidor da Malha.
// O token do SonarQube do usuário segue as mesmas regras, em `sonar-token.bin`, e o login que o ZAP usa nas páginas
// fechadas de cada projeto (um cabeçalho), em `zap-auth.bin`.

export type { Provider, PublicSettings };

/** Cifra/decifra segredos. Em produção é o `safeStorage` do Electron. */
export interface SecretCodec {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(cipher: Buffer): string;
}

export interface SettingsEnv {
  /** Fonte usada enquanto a pessoa não escolher outra. Padrão: o Claude Code instalado. */
  defaultProvider?: Provider;
}

/** As fontes de IA: o Claude Code e o Codex que a pessoa já tem instalados (com o login dela) e a API key da Anthropic. */
export const PROVIDERS: readonly Provider[] = ["claude-code", "codex", "api"];

const KEY_PATTERN = /^sk-ant-[A-Za-z0-9_-]{20,}$/;

export function validateApiKey(raw: string): { ok: true; key: string } | { ok: false; reason: string } {
  const key = raw.trim();
  if (!key) return { ok: false, reason: "informe a chave" };
  if (/\s/.test(key)) return { ok: false, reason: "a chave não pode ter espaços ou quebras de linha" };
  if (!key.startsWith("sk-ant-")) return { ok: false, reason: 'chaves da Anthropic começam com "sk-ant-"' };
  if (!KEY_PATTERN.test(key)) return { ok: false, reason: "o formato da chave não parece válido (confira se copiou inteira)" };
  return { ok: true, key };
}

export const DEFAULT_SONAR_URL = "http://localhost:9000";

export function validateSonarUrl(raw: string): { ok: true; url: string } | { ok: false; reason: string } {
  const url = raw.trim().replace(/\/+$/, "");
  if (!url) return { ok: true, url: DEFAULT_SONAR_URL };
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, reason: "o endereço precisa começar com http:// ou https://" };
    if (u.username || u.password) return { ok: false, reason: "não coloque usuário ou senha no endereço; use o token" };
  } catch {
    return { ok: false, reason: "endereço inválido (ex.: http://localhost:9000)" };
  }
  return { ok: true, url };
}

export function validateSonarToken(raw: string): { ok: true; token: string } | { ok: false; reason: string } {
  const token = raw.trim();
  if (!token) return { ok: false, reason: "informe o token" };
  if (/\s/.test(token)) return { ok: false, reason: "o token não pode ter espaços ou quebras de linha" };
  if (token.length < 10 || token.length > 200) return { ok: false, reason: "o token não parece completo (confira se copiou inteiro)" };
  return { ok: true, token };
}

/** Padrões para deixar fora da análise do SonarQube: caminhos e curingas só (vão na linha de comando do scanner). */
export const SONAR_EXCLUSION = /^[\w\-./*?]{1,200}$/;
/** Um caminho do app que o ZAP nunca ataca: começa com "/", com curingas * e **. */
export const ZAP_PATH = /^\/[\w\-./*~%]{0,199}$/;
const ZAP_ALERT_ID = /^zap:[\w.-]{1,40}:[\w.-]{1,40}$/;
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
const PROJECT_ID = /^[\w-]{1,80}$/;
const LOCAL_URL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?(\/[^\s]*)?$/i;
const MAX_LIST = 30;
const MAX_IGNORED = 200;
export const ZAP_MINUTES = { passive: { min: 2, max: 60, default: 15 }, active: { min: 10, max: 240, default: 60 } } as const;

function cleanList(raw: unknown, valid: RegExp, what: string): string[] {
  if (!Array.isArray(raw)) throw new Error(`${what}: lista inválida`);
  const out: string[] = [];
  for (const item of raw) {
    const v = typeof item === "string" ? item.trim() : "";
    if (!v) continue;
    if (!valid.test(v)) throw new Error(`${what}: "${v.slice(0, 60)}" não é um padrão aceito`);
    if (!out.includes(v)) out.push(v);
  }
  if (out.length > MAX_LIST) throw new Error(`${what}: no máximo ${MAX_LIST}`);
  return out;
}

function minutes(raw: unknown, range: { min: number; max: number }, what: string): number {
  const n = typeof raw === "number" ? Math.round(raw) : NaN;
  if (!Number.isFinite(n) || n < range.min || n > range.max) throw new Error(`${what}: entre ${range.min} e ${range.max} minutos`);
  return n;
}

interface StoredZapProject {
  urlMode?: "fixed";
  url?: string;
  neverAttack?: string[];
  ignored?: ZapIgnored[];
}

/** O login de um projeto para o ZAP: um cabeçalho (ex.: Authorization) com o valor. Só no arquivo cifrado. */
interface ZapAuth {
  header: string;
  value: string;
}

interface Stored {
  provider?: Provider;
  model?: string;
  notch?: boolean;
  /** Ausente = ligada (o padrão): fechar a janela deixa o Malha na bandeja. */
  background?: boolean;
  look?: Look;
  sonarUrl?: string;
  sonarBranches?: boolean;
  /** Ausente = ligada (o padrão): uma análise do SonarQube por vez. */
  sonarQueue?: boolean;
  sonarExclusions?: string[];
  zapPassiveMin?: number;
  zapActiveMin?: number;
  /** Ausente = desligado (o padrão): os alertas "Info" do ZAP ficam fora da lista. */
  zapShowInfo?: boolean;
  zapProjects?: Record<string, StoredZapProject>;
}

function readZapProjects(raw: unknown): Record<string, StoredZapProject> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const out: Record<string, StoredZapProject> = {};
  for (const [id, v] of Object.entries(raw as Record<string, StoredZapProject>)) {
    if (!PROJECT_ID.test(id) || !v || typeof v !== "object") continue;
    const p: StoredZapProject = {};
    if (v.urlMode === "fixed") p.urlMode = "fixed";
    if (typeof v.url === "string" && LOCAL_URL.test(v.url)) p.url = v.url;
    if (Array.isArray(v.neverAttack)) p.neverAttack = v.neverAttack.filter((x) => typeof x === "string" && ZAP_PATH.test(x)).slice(0, MAX_LIST);
    if (Array.isArray(v.ignored))
      p.ignored = v.ignored
        .filter((x) => x && typeof x.id === "string" && ZAP_ALERT_ID.test(x.id))
        .map((x) => ({ id: x.id, title: String(x.title ?? "").slice(0, 300), at: String(x.at ?? "").slice(0, 40) }))
        .slice(0, MAX_IGNORED);
    out[id] = p;
  }
  return out;
}

export class Settings {
  private stored: Stored;

  constructor(
    private readonly dir: string,
    private readonly codec: SecretCodec,
    private readonly env: SettingsEnv,
  ) {
    mkdirSync(dir, { recursive: true });
    this.stored = this.readStored();
  }

  private get settingsFile() {
    return join(this.dir, "settings.json");
  }
  private get secretsFile() {
    return join(this.dir, "secrets.bin");
  }
  private get sonarTokenFile() {
    return join(this.dir, "sonar-token.bin");
  }
  private get zapAuthFile() {
    return join(this.dir, "zap-auth.bin");
  }

  private readStored(): Stored {
    try {
      const raw = JSON.parse(readFileSync(this.settingsFile, "utf8")) as Stored;
      return {
        // Fonte que não existe mais (ex.: o antigo "outro provedor") volta ao padrão
        provider: PROVIDERS.includes(raw.provider as Provider) ? raw.provider : undefined,
        model: typeof raw.model === "string" ? raw.model.slice(0, 100) : undefined,
        sonarUrl: typeof raw.sonarUrl === "string" && validateSonarUrl(raw.sonarUrl).ok ? raw.sonarUrl : undefined,
        sonarBranches: raw.sonarBranches === true,
        ...(raw.sonarQueue === false ? { sonarQueue: false } : {}),
        ...(Array.isArray(raw.sonarExclusions) ? { sonarExclusions: raw.sonarExclusions.filter((e) => typeof e === "string" && SONAR_EXCLUSION.test(e)).slice(0, MAX_LIST) } : {}),
        ...(typeof raw.zapPassiveMin === "number" ? { zapPassiveMin: raw.zapPassiveMin } : {}),
        ...(typeof raw.zapActiveMin === "number" ? { zapActiveMin: raw.zapActiveMin } : {}),
        ...(raw.zapShowInfo === true ? { zapShowInfo: true } : {}),
        ...(readZapProjects(raw.zapProjects) ? { zapProjects: readZapProjects(raw.zapProjects) } : {}),
        ...(typeof raw.notch === "boolean" ? { notch: raw.notch } : {}),
        ...(raw.background === false ? { background: false } : {}),
        ...(raw.look === "ascii" ? { look: "ascii" as const } : {}),
      };
    } catch {
      return {}; // arquivo ausente ou corrompido: volta ao padrão em vez de impedir o app de abrir
    }
  }

  /** Grava de forma atômica: um corte de energia no meio não deixa o arquivo pela metade. */
  private writeAtomic(file: string, data: string | Buffer) {
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, data);
    renameSync(tmp, file);
  }

  /** A chave em claro. SÓ para uso do processo principal ao iniciar uma execução. */
  apiKey(): string | undefined {
    try {
      return this.codec.decrypt(readFileSync(this.secretsFile));
    } catch {
      return undefined; // sem arquivo, ou não decifra (outro usuário/máquina): tratado como sem chave
    }
  }

  /** O token do SonarQube em claro. SÓ para o processo principal (execução e teste de conexão). */
  sonarToken(): string | undefined {
    try {
      return this.codec.decrypt(readFileSync(this.sonarTokenFile));
    } catch {
      return undefined;
    }
  }

  /** O servidor do SonarQube para o engine, com o token decifrado. */
  sonarServer(): { url: string; token?: string; branches: boolean; queue: boolean; exclusions?: string[] } {
    const exclusions = this.stored.sonarExclusions;
    return {
      url: this.stored.sonarUrl ?? DEFAULT_SONAR_URL,
      token: this.sonarToken(),
      branches: this.stored.sonarBranches === true,
      queue: this.stored.sonarQueue !== false,
      ...(exclusions?.length ? { exclusions } : {}),
    };
  }

  private zapAuths(): Record<string, ZapAuth> {
    try {
      const all = JSON.parse(this.codec.decrypt(readFileSync(this.zapAuthFile))) as Record<string, ZapAuth>;
      return all && typeof all === "object" ? all : {};
    } catch {
      return {};
    }
  }

  private zapMinutes(kind: "passive" | "active"): number {
    const range = ZAP_MINUTES[kind];
    const v = kind === "passive" ? this.stored.zapPassiveMin : this.stored.zapActiveMin;
    return typeof v === "number" && v >= range.min && v <= range.max ? v : range.default;
  }

  /** O que a conferência do ZAP precisa para um projeto, com o login decifrado. SÓ para o processo principal. */
  zapRun(projectId: string): { passiveMs: number; activeMs: number; showInfo: boolean; neverAttack: string[]; ignored: Set<string>; auth?: ZapAuth } {
    const p = this.stored.zapProjects?.[projectId];
    const auth = this.zapAuths()[projectId];
    return {
      passiveMs: this.zapMinutes("passive") * 60_000,
      activeMs: this.zapMinutes("active") * 60_000,
      showInfo: this.stored.zapShowInfo === true,
      neverAttack: p?.neverAttack ?? [],
      ignored: new Set((p?.ignored ?? []).map((i) => i.id)),
      ...(auth && HEADER_NAME.test(auth.header) && typeof auth.value === "string" ? { auth } : {}),
    };
  }

  private zapProjectsPublic(): Record<string, ZapProjectSettings> {
    const auths = this.zapAuths();
    const ids = new Set([...Object.keys(this.stored.zapProjects ?? {}), ...Object.keys(auths)]);
    const out: Record<string, ZapProjectSettings> = {};
    for (const id of ids) {
      const p = this.stored.zapProjects?.[id] ?? {};
      const a = auths[id];
      out[id] = {
        urlMode: p.urlMode === "fixed" ? "fixed" : "terminal",
        url: p.url ?? "",
        neverAttack: p.neverAttack ?? [],
        ignored: p.ignored ?? [],
        auth: a ? { header: a.header, hint: a.value.length > 8 ? `…${a.value.slice(-4)}` : "…" } : null,
      };
    }
    return out;
  }

  get(): PublicSettings {
    const key = this.apiKey();
    const sonarToken = this.sonarToken();
    const requested = this.stored.provider ?? this.env.defaultProvider ?? "claude-code";
    return {
      provider: PROVIDERS.includes(requested) ? requested : "api",
      availableProviders: [...PROVIDERS],
      model: this.stored.model ?? "",
      hasApiKey: key !== undefined,
      apiKeyHint: key ? `sk-ant-…${key.slice(-4)}` : null,
      secureStorage: this.codec.isAvailable(),
      sonar: {
        url: this.stored.sonarUrl ?? DEFAULT_SONAR_URL,
        branches: this.stored.sonarBranches === true,
        queue: this.stored.sonarQueue !== false,
        hasToken: sonarToken !== undefined,
        tokenHint: sonarToken ? `${sonarToken.slice(0, 4)}…${sonarToken.slice(-4)}` : null,
        exclusions: this.stored.sonarExclusions ?? [],
      },
      zap: {
        passiveMinutes: this.zapMinutes("passive"),
        activeMinutes: this.zapMinutes("active"),
        showInfo: this.stored.zapShowInfo === true,
        projects: this.zapProjectsPublic(),
      },
      // Ligado por padrão no Windows
      notch: this.stored.notch ?? process.platform === "win32",
      background: this.stored.background !== false,
      look: this.stored.look ?? "default",
    };
  }

  update(patch: SettingsPatch): PublicSettings {
    if (patch.provider !== undefined) {
      if (!PROVIDERS.includes(patch.provider)) throw new Error("esta fonte de IA não existe neste app");
      this.stored.provider = patch.provider;
    }
    if (patch.model !== undefined) this.stored.model = patch.model.trim().slice(0, 100);
    if (patch.sonarUrl !== undefined) {
      const v = validateSonarUrl(patch.sonarUrl);
      if (!v.ok) throw new Error(`endereço do SonarQube inválido: ${v.reason}`);
      this.stored.sonarUrl = v.url;
    }
    if (patch.sonarBranches !== undefined) this.stored.sonarBranches = patch.sonarBranches === true;
    if (patch.sonarQueue !== undefined) this.stored.sonarQueue = patch.sonarQueue === true;
    if (patch.sonarExclusions !== undefined) this.stored.sonarExclusions = cleanList(patch.sonarExclusions, SONAR_EXCLUSION, "ignorar na análise");
    if (patch.zapPassiveMinutes !== undefined) this.stored.zapPassiveMin = minutes(patch.zapPassiveMinutes, ZAP_MINUTES.passive, "varredura passiva");
    if (patch.zapActiveMinutes !== undefined) this.stored.zapActiveMin = minutes(patch.zapActiveMinutes, ZAP_MINUTES.active, "varredura ativa");
    if (patch.zapShowInfo !== undefined) this.stored.zapShowInfo = patch.zapShowInfo === true;
    if (patch.notch !== undefined) this.stored.notch = patch.notch;
    if (patch.background !== undefined) this.stored.background = patch.background === true;
    if (patch.look !== undefined) this.stored.look = patch.look === "ascii" ? "ascii" : "default";
    this.writeAtomic(this.settingsFile, JSON.stringify(this.stored, null, 2));
    return this.get();
  }

  setApiKey(raw: string): PublicSettings {
    const v = validateApiKey(raw);
    if (!v.ok) throw new Error(`API key inválida: ${v.reason}`);
    if (!this.codec.isAvailable()) {
      throw new Error("este sistema não oferece armazenamento seguro de segredos; por segurança a chave não será gravada em texto puro");
    }
    this.writeAtomic(this.secretsFile, this.codec.encrypt(v.key));
    return this.get();
  }

  clearApiKey(): PublicSettings {
    rmSync(this.secretsFile, { force: true });
    return this.get();
  }

  setSonarToken(raw: string): PublicSettings {
    const v = validateSonarToken(raw);
    if (!v.ok) throw new Error(`token do SonarQube inválido: ${v.reason}`);
    if (!this.codec.isAvailable()) {
      throw new Error("este sistema não oferece armazenamento seguro de segredos; por segurança o token não será gravado em texto puro");
    }
    this.writeAtomic(this.sonarTokenFile, this.codec.encrypt(v.token));
    return this.get();
  }

  clearSonarToken(): PublicSettings {
    rmSync(this.sonarTokenFile, { force: true });
    return this.get();
  }

  /** O que o ZAP usa num projeto: endereço, caminhos que nunca ataca e alertas ignorados. */
  updateZapProject(projectId: string, patch: ZapProjectPatch): PublicSettings {
    if (!PROJECT_ID.test(projectId)) throw new Error("projeto inválido");
    const all = (this.stored.zapProjects ??= {});
    const p = (all[projectId] ??= {});
    if (patch.urlMode !== undefined) {
      if (patch.urlMode === "fixed") p.urlMode = "fixed";
      else delete p.urlMode;
    }
    if (patch.url !== undefined) {
      const url = patch.url.trim();
      if (url && !LOCAL_URL.test(url)) throw new Error("o ZAP só confere endereços deste computador (ex.: http://localhost:5173)");
      if (url) p.url = url;
      else delete p.url;
    }
    if (patch.neverAttack !== undefined) p.neverAttack = cleanList(patch.neverAttack, ZAP_PATH, "nunca atacar");
    if (patch.ignore) {
      const { id, title } = patch.ignore;
      if (typeof id !== "string" || !ZAP_ALERT_ID.test(id)) throw new Error("só alertas do ZAP podem ser ignorados aqui");
      const list = (p.ignored ?? []).filter((i) => i.id !== id);
      list.unshift({ id, title: String(title ?? "").slice(0, 300), at: new Date().toISOString() });
      p.ignored = list.slice(0, MAX_IGNORED);
    }
    if (patch.unignore !== undefined) p.ignored = (p.ignored ?? []).filter((i) => i.id !== patch.unignore);
    this.writeAtomic(this.settingsFile, JSON.stringify(this.stored, null, 2));
    return this.get();
  }

  setZapAuth(projectId: string, header: string, value: string): PublicSettings {
    if (!PROJECT_ID.test(projectId)) throw new Error("projeto inválido");
    const name = header.trim();
    if (!HEADER_NAME.test(name) || /^(host|content-length|transfer-encoding|connection)$/i.test(name)) throw new Error("nome de cabeçalho inválido (ex.: Authorization)");
    const v = value.trim();
    if (!v) throw new Error("informe o valor do cabeçalho");
    if (/[\r\n\0]/.test(v) || v.length > 4096) throw new Error("o valor não pode ter quebras de linha nem passar de 4096 caracteres");
    if (!this.codec.isAvailable()) throw new Error("este sistema não oferece armazenamento seguro de segredos; por segurança o login não será gravado em texto puro");
    const all = this.zapAuths();
    all[projectId] = { header: name, value: v };
    this.writeAtomic(this.zapAuthFile, this.codec.encrypt(JSON.stringify(all)));
    return this.get();
  }

  clearZapAuth(projectId: string): PublicSettings {
    const all = this.zapAuths();
    delete all[projectId];
    if (Object.keys(all).length) this.writeAtomic(this.zapAuthFile, this.codec.encrypt(JSON.stringify(all)));
    else rmSync(this.zapAuthFile, { force: true });
    return this.get();
  }
}
