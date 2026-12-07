import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Look, Provider, PublicSettings, SettingsPatch } from "../shared/api";

// Configurações do usuário no processo principal. O que não é segredo fica em `settings.json`; a API key
// do usuário fica em `secrets.bin`, CIFRADA pelo sistema (DPAPI no Windows, via safeStorage do Electron).
// A chave nunca é devolvida à interface (só um indício com os 4 últimos caracteres) e nunca vai ao servidor da Malha.
// O token do SonarQube do usuário segue as mesmas regras, em `sonar-token.bin`.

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
  sonarServer(): { url: string; token?: string; branches: boolean; queue: boolean } {
    return { url: this.stored.sonarUrl ?? DEFAULT_SONAR_URL, token: this.sonarToken(), branches: this.stored.sonarBranches === true, queue: this.stored.sonarQueue !== false };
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
}
