import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { killTree } from "@malha/engine";
import type { McpServer } from "@malha/engine/types";
import type { McpServerInput, McpServerPublic, McpToolInfo } from "../shared/mcp";
import type { SecretCodec } from "./settings";

// Ferramentas externas (servidores MCP): o cadastro fica no app, com os valores do ambiente e dos cabeçalhos cifrados
// pelo cofre do sistema. Cada agente liga as que quiser; na execução, o runner recebe só as dele.

interface Stored extends Omit<McpServerPublic, "envKeys" | "headerKeys"> {
  envKeys: string[];
  headerKeys: string[];
  /** { env, headers } cifrado (base64). */
  secret?: string;
  /** Sem cofre no sistema, guardado sem cifra (avisado na tela). */
  plain?: boolean;
}

const ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const KEY = /^[A-Za-z_][A-Za-z0-9_-]{0,99}$/;

/** "Banco da Loja" → "banco-da-loja" (o nome que o agente vê nas ferramentas: mcp__banco-da-loja__…). */
export function mcpSlug(name: string): string {
  const s = name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return s || "ferramenta";
}

/** O endereço de uma ferramenta: https://, ou http:// só no próprio computador. */
function assertToolUrl(url: string): void {
  let ok = false;
  try {
    const u = new URL(url);
    ok = u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname));
  } catch {
    ok = false;
  }
  if (!ok) throw new Error("o endereço precisa ser https:// (ou http:// no próprio computador)");
}

export class McpRegistry {
  private file: string;
  constructor(
    dir: string,
    private readonly codec: SecretCodec,
  ) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, "mcp.json");
  }

  private read(): Stored[] {
    if (!existsSync(this.file)) return [];
    let raw: { servers?: unknown };
    try {
      raw = JSON.parse(readFileSync(this.file, "utf8")) as { servers?: unknown };
    } catch {
      // Arquivo estragado: guarda uma cópia antes que o próximo salvar escreva por cima (e leve as chaves junto)
      const bad = `${this.file}.estragado`;
      try {
        if (!existsSync(bad)) copyFileSync(this.file, bad);
      } catch {
        // sem cópia; a lista vazia abaixo continua valendo
      }
      return [];
    }
    if (!Array.isArray(raw.servers)) return [];
    // Só as entradas com o mínimo de forma: uma linha estranha não derruba a lista toda
    return raw.servers.filter(
      (s): s is Stored => !!s && typeof s === "object" && typeof (s as Stored).id === "string" && typeof (s as Stored).name === "string" && ((s as Stored).transport === "stdio" || (s as Stored).transport === "http"),
    );
  }
  private write(list: Stored[]): void {
    // Grava num arquivo ao lado e troca de uma vez: o app fechar no meio nunca deixa o cadastro pela metade
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ servers: list }, null, 2));
    renameSync(tmp, this.file);
  }
  private secretsOf(s: Stored): { env: Record<string, string>; headers: Record<string, string> } {
    if (!s.secret) return { env: {}, headers: {} };
    const buf = Buffer.from(s.secret, "base64");
    const text = s.plain ? buf.toString("utf8") : this.codec.decrypt(buf);
    const v = JSON.parse(text) as { env?: Record<string, string>; headers?: Record<string, string> };
    return { env: v.env ?? {}, headers: v.headers ?? {} };
  }
  private seal(env: Record<string, string>, headers: Record<string, string>): Pick<Stored, "secret" | "plain"> {
    if (!Object.keys(env).length && !Object.keys(headers).length) return {};
    const text = JSON.stringify({ env, headers });
    if (this.codec.isAvailable()) return { secret: this.codec.encrypt(text).toString("base64") };
    return { secret: Buffer.from(text, "utf8").toString("base64"), plain: true };
  }

  list(): McpServerPublic[] {
    return this.read().map(({ secret: _s, plain, ...pub }) => ({ ...pub, ...(plain ? { unencrypted: true } : {}) }));
  }

  save(input: McpServerInput): McpServerPublic {
    const name = typeof input?.name === "string" ? input.name.trim().slice(0, 60) : "";
    if (!name) throw new Error("dê um nome à ferramenta");
    const transport = input.transport === "http" ? "http" : "stdio";
    const list = this.read();
    const prev = input.id ? list.find((s) => s.id === input.id) : undefined;
    if (input.id && !prev) throw new Error("ferramenta não encontrada");
    let id = prev?.id ?? mcpSlug(name);
    if (!prev) for (let i = 2; list.some((s) => s.id === id); i++) id = `${mcpSlug(name).slice(0, 36)}-${i}`;
    if (!ID.test(id)) throw new Error("nome inválido para a ferramenta");

    const old = prev ? this.secretsOf(prev) : { env: {}, headers: {} };
    // Valor vazio/ausente numa chave que já existia = mantém o que estava guardado
    const merge = (rows: McpServerInput["env"], before: Record<string, string>): Record<string, string> => {
      const out: Record<string, string> = {};
      for (const r of rows ?? []) {
        const key = typeof r?.key === "string" ? r.key.trim() : "";
        if (!key) continue;
        if (!KEY.test(key)) throw new Error(`nome inválido: "${key}"`);
        const value = typeof r.value === "string" && r.value !== "" ? r.value : before[key];
        if (value === undefined) throw new Error(`informe o valor de ${key}`);
        out[key] = value;
      }
      return out;
    };
    const env = transport === "stdio" ? merge(input.env, old.env) : {};
    const headers = transport === "http" ? merge(input.headers, old.headers) : {};
    let base: Pick<Stored, "command" | "args" | "url">;
    if (transport === "stdio") {
      const command = typeof input.command === "string" ? input.command.trim() : "";
      if (!command) throw new Error("informe o comando que inicia a ferramenta (ex.: npx)");
      const args = (Array.isArray(input.args) ? input.args : []).filter((a): a is string => typeof a === "string").map((a) => a.trim()).filter(Boolean).slice(0, 40);
      base = { command, args };
    } else {
      const url = typeof input.url === "string" ? input.url.trim() : "";
      assertToolUrl(url);
      base = { url };
    }
    const stored: Stored = {
      id,
      name,
      ...(typeof input.description === "string" && input.description.trim() ? { description: input.description.trim().slice(0, 300) } : {}),
      transport,
      ...base,
      envKeys: Object.keys(env),
      headerKeys: Object.keys(headers),
      createdAt: prev?.createdAt ?? new Date().toISOString(),
      ...this.seal(env, headers),
    };
    this.write([...list.filter((s) => s.id !== id), stored].sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
    return this.list().find((s) => s.id === id)!;
  }

  /** Uma ferramenta que veio num pacote: sem os valores secretos (ficam faltando até você preencher). */
  saveImported(t: { name: string; description?: string; transport: "stdio" | "http"; command?: string; args?: string[]; url?: string; envKeys: string[]; headerKeys: string[] }): McpServerPublic {
    // A mesma regra de quem cadastra à mão: um pacote não traz endereço http:// de fora
    if (t.transport === "http") assertToolUrl(t.url ?? "");
    const list = this.read();
    let id = mcpSlug(t.name);
    for (let i = 2; list.some((s) => s.id === id); i++) id = `${mcpSlug(t.name).slice(0, 36)}-${i}`;
    const envKeys = t.transport === "stdio" ? t.envKeys.filter((k) => KEY.test(k)) : [];
    const headerKeys = t.transport === "http" ? t.headerKeys.filter((k) => KEY.test(k)) : [];
    const stored: Stored = {
      id,
      name: t.name.slice(0, 60),
      ...(t.description ? { description: t.description.slice(0, 300) } : {}),
      transport: t.transport,
      ...(t.transport === "stdio" ? { command: t.command ?? "", args: t.args ?? [] } : { url: t.url ?? "" }),
      envKeys,
      headerKeys,
      ...(envKeys.length + headerKeys.length ? { missingKeys: [...envKeys, ...headerKeys] } : {}),
      createdAt: new Date().toISOString(),
    };
    this.write([...list, stored]);
    return this.list().find((s) => s.id === id)!;
  }

  remove(id: string): void {
    this.write(this.read().filter((s) => s.id !== id));
  }

  /** As ferramentas de um agente, prontas para o runner. Falha se alguma foi apagada. */
  resolve(ids: string[], platform: NodeJS.Platform = process.platform): McpServer[] {
    const list = this.read();
    return [...new Set(ids)].map((id) => {
      const s = list.find((x) => x.id === id);
      if (!s) throw new Error(`a ferramenta externa "${id}" foi apagada: tire ela do agente ou cadastre de novo`);
      if (s.missingKeys?.length) throw new Error(`a ferramenta "${s.name}" ainda precisa de ${s.missingKeys.join(", ")}: preencha em Ferramentas`);
      const { env, headers } = this.secretsOf(s);
      if (s.transport === "http") return { name: s.id, transport: "http", url: s.url ?? "", headers };
      return { name: s.id, transport: "stdio", ...windowsLauncher(s.command ?? "", s.args ?? [], platform), env };
    });
  }
}

/** No Windows, npx/npm e scripts .cmd só rodam pelo cmd (o Claude Code e o Codex chamam o programa direto). */
export function windowsLauncher(command: string, args: string[], platform: NodeJS.Platform): { command: string; args: string[] } {
  if (platform !== "win32") return { command, args };
  const ext = extname(command).toLowerCase();
  const bare = basename(command, ext).toLowerCase();
  if (ext === ".cmd" || ext === ".bat" || (!ext && ["npx", "npm", "pnpm", "pnpx", "yarn", "bunx"].includes(bare))) return { command: "cmd", args: ["/c", command, ...args] };
  return { command, args };
}

// ── Testar: conversa MCP de verdade (initialize → tools/list) ──

const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "malha", version: "0.11.0" } } };
const LIST = { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} };
const INITIALIZED = { jsonrpc: "2.0", method: "notifications/initialized" };

function toolsOf(msg: unknown): McpToolInfo[] {
  const tools = (msg as { result?: { tools?: unknown } })?.result?.tools;
  return Array.isArray(tools)
    ? tools.flatMap((t) => {
        const x = t as { name?: unknown; description?: unknown };
        return typeof x.name === "string" ? [{ name: x.name, ...(typeof x.description === "string" ? { description: x.description.slice(0, 200) } : {}) }] : [];
      })
    : [];
}

/** Liga a ferramenta, pergunta o que ela oferece e desliga. */
export function probeMcp(server: McpServer, timeoutMs = 30_000): Promise<McpToolInfo[]> {
  return server.transport === "http" ? probeHttp(server, timeoutMs) : probeStdio(server, timeoutMs);
}

function probeStdio(s: Extract<McpServer, { transport: "stdio" }>, timeoutMs: number): Promise<McpToolInfo[]> {
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(s.command, s.args, { env: { ...process.env, ...s.env }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    } catch (err) {
      return reject(err instanceof Error ? err : new Error(String(err)));
    }
    let buf = "";
    let errText = "";
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      // A árvore toda: "npx algo" abre o node da ferramenta como filho, e só matar o npx o deixaria rodando.
      if (child.exitCode === null) killTree(child);
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new Error(`a ferramenta não respondeu em ${Math.round(timeoutMs / 1000)} s${errText ? `: ${errText.trim().slice(-300)}` : ""}`))), timeoutMs);
    const send = (m: unknown) => child.stdin?.write(JSON.stringify(m) + "\n");
    child.on("error", (e) => finish(() => reject(new Error(`não deu para iniciar "${s.command}": ${e.message}`))));
    child.on("exit", (code) => finish(() => reject(new Error(`a ferramenta fechou (código ${code})${errText ? `: ${errText.trim().slice(-300)}` : ""}`))));
    child.stderr?.on("data", (d: Buffer) => (errText = (errText + d.toString()).slice(-2000)));
    child.stdout?.on("data", (d: Buffer) => {
      buf += d.toString();
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let msg: { id?: number; error?: { message?: string } };
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.error) return finish(() => reject(new Error(`a ferramenta respondeu com erro: ${msg.error?.message ?? "?"}`)));
        if (msg.id === 1) {
          send(INITIALIZED);
          send(LIST);
        } else if (msg.id === 2) {
          const tools = toolsOf(msg);
          finish(() => resolve(tools));
        }
      }
    });
    send(INIT);
  });
}

async function probeHttp(s: Extract<McpServer, { transport: "http" }>, timeoutMs: number): Promise<McpToolInfo[]> {
  const signal = AbortSignal.timeout(timeoutMs);
  let session: string | null = null;
  const post = async (body: unknown, expectReply: boolean): Promise<unknown> => {
    const res = await fetch(s.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(session ? { "mcp-session-id": session } : {}), ...s.headers },
      body: JSON.stringify(body),
      signal,
    });
    if (res.status === 401 || res.status === 403) throw new Error("o endereço pediu login (confira o cabeçalho de autorização)");
    if (!res.ok && res.status !== 202) throw new Error(`o endereço respondeu ${res.status}`);
    session ??= res.headers.get("mcp-session-id");
    if (!expectReply) return null;
    const text = await res.text();
    if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
      // A resposta vem como eventos: a primeira linha "data:" com o JSON
      for (const line of text.split(/\r?\n/)) if (line.startsWith("data:")) return JSON.parse(line.slice(5).trim());
      throw new Error("resposta vazia do endereço");
    }
    return JSON.parse(text);
  };
  const init = (await post(INIT, true)) as { error?: { message?: string } };
  if (init?.error) throw new Error(`o endereço respondeu com erro: ${init.error.message ?? "?"}`);
  await post(INITIALIZED, false);
  return toolsOf(await post(LIST, true));
}
