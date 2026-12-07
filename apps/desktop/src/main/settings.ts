import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Look, Provider, PublicSettings, SettingsPatch } from "../shared/api";
import { checkCompat, compatPreset, type CompatId, type CompatPublic } from "../shared/providers";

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
  /** O app instalado não oferece o provedor "claude-code" (usa o login pessoal do `claude`), salvo liberação explícita. */
  packaged: boolean;
  allowClaudeCode: boolean;
  /** Provedor usado enquanto o usuário não escolher outro (o build pessoal começa no login do claude). */
  defaultProvider?: Provider;
}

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
  /** O outro provedor (OpenRouter, Ollama…): a chave fica em compat-<id>.bin, cifrada. */
  compat?: { id: CompatId; baseUrl: string; model: string };
}

/** Chave de outro provedor: sem espaços, de tamanho razoável (cada provedor tem o seu formato). */
export function validateCompatKey(raw: string): { ok: true; key: string } | { ok: false; reason: string } {
  const key = raw.trim();
  if (!key) return { ok: false, reason: "informe a chave" };
  if (/\s/.test(key)) return { ok: false, reason: "a chave não pode ter espaços ou quebras de linha" };
  if (key.length < 8 || key.length > 400) return { ok: false, reason: "a chave não parece completa (confira se copiou inteira)" };
  return { ok: true, key };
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
        provider: raw.provider === "api" || raw.provider === "claude-code" || raw.provider === "compat" ? raw.provider : undefined,
        ...(raw.compat ? (() => {
          try {
            return { compat: checkCompat(raw.compat) };
          } catch {
            return {}; // configuração estragada: volta a pedir
          }
        })() : {}),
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

  private get available(): Provider[] {
    return this.env.packaged && !this.env.allowClaudeCode ? ["api", "compat"] : ["api", "claude-code", "compat"];
  }

  private compatKeyFile(id: CompatId) {
    return join(this.dir, `compat-${id}.bin`);
  }

  /** O provedor configurado, com a chave em claro. SÓ para o processo principal (execução, lista e teste). */
  compat(): { id: CompatId; baseUrl: string; model: string; key: string | undefined } | null {
    const c = this.stored.compat;
    if (!c) return null;
    let key: string | undefined;
    try {
      key = this.codec.decrypt(readFileSync(this.compatKeyFile(c.id)));
    } catch {
      key = undefined;
    }
    // Local (Ollama) não precisa de chave: vai um token qualquer, que ele ignora.
    if (!key && compatPreset(c.id)?.local) key = "ollama";
    return { ...c, key };
  }

  private compatPublic(): CompatPublic | null {
    const c = this.stored.compat;
    if (!c) return null;
    let stored: string | undefined;
    try {
      stored = this.codec.decrypt(readFileSync(this.compatKeyFile(c.id)));
    } catch {
      stored = undefined;
    }
    const local = compatPreset(c.id)?.local === true;
    return { ...c, hasKey: stored !== undefined || local, keyHint: stored ? `…${stored.slice(-4)}` : null };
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
    const requested = this.stored.provider ?? this.env.defaultProvider ?? "api";
    return {
      provider: this.available.includes(requested) ? requested : "api",
      availableProviders: this.available,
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
      compat: this.compatPublic(),
    };
  }

  update(patch: SettingsPatch): PublicSettings {
    if (patch.provider !== undefined) {
      if (!this.available.includes(patch.provider)) throw new Error("este provedor não está disponível neste app");
      this.stored.provider = patch.provider;
    }
    if (patch.model !== undefined) this.stored.model = patch.model.trim().slice(0, 100);
    if (patch.compat !== undefined) this.stored.compat = checkCompat(patch.compat);
    if (this.stored.provider === "compat" && !this.stored.compat) throw new Error("escolha o provedor e o modelo antes");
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

  setCompatKey(raw: string): PublicSettings {
    const c = this.stored.compat;
    if (!c) throw new Error("escolha o provedor antes de colar a chave");
    const v = validateCompatKey(raw);
    if (!v.ok) throw new Error(`chave inválida: ${v.reason}`);
    if (!this.codec.isAvailable()) {
      throw new Error("este sistema não oferece armazenamento seguro de segredos; por segurança a chave não será gravada em texto puro");
    }
    this.writeAtomic(this.compatKeyFile(c.id), this.codec.encrypt(v.key));
    return this.get();
  }

  clearCompatKey(): PublicSettings {
    if (this.stored.compat) rmSync(this.compatKeyFile(this.stored.compat.id), { force: true });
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
