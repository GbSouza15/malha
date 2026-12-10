import { execFile, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { addUsage, argvSpawnSpec, CODEX_COMPACT_TOKENS, codexUsage, killTree } from "@malha/engine";
import type { AgentProgress, AgentRunRequest, AgentRunResult, AgentRunner, McpServer, TokenUsage } from "@malha/engine/types";

// Runner que usa o Codex instalado neste computador, com o login (assinatura ChatGPT) de quem está usando.
// Como o runner-claude-cli, o login fica com o Codex. Roda `codex exec --json`, sem a configuração pessoal do usuário
// (--ignore-user-config): o agente só tem o que o bloco define, sem os MCPs e plugins de quem está logado.

export interface CodexRunnerOptions {
  /** Caminho do executável. Padrão: a versão mais nova encontrada (veja `findCodex`). */
  executable?: string;
  /** Modelo quando o nó não define um. Padrão: o que o Codex marca como padrão para a conta. */
  defaultModel?: string;
}

// ── Achar o Codex ───────────────────────────────────────────────────────

/** Onde o Codex costuma estar: o PATH (npm) e as versões que o app Codex instala em %LOCALAPPDATA%. */
export function codexCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  const out: string[] = [];
  const add = (p: string) => existsSync(p) && !out.includes(p) && out.push(p);
  const win = process.platform === "win32";
  for (const dir of (env["PATH"] ?? env["Path"] ?? "").split(delimiter).filter(Boolean)) {
    for (const name of win ? ["codex.exe", "codex.cmd"] : ["codex"]) add(join(dir, name));
  }
  const local = env["LOCALAPPDATA"];
  if (local) {
    const bin = join(local, "OpenAI", "Codex", "bin");
    add(join(bin, "codex.exe"));
    try {
      for (const d of readdirSync(bin, { withFileTypes: true })) if (d.isDirectory()) add(join(bin, d.name, "codex.exe"));
    } catch {
      // app Codex não instalado
    }
  }
  return out;
}

/** "codex-cli 0.166.0-alpha.6" → [0, 166, 0]; null se não der para ler. */
export function parseCodexVersion(text: string): number[] | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(text);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

const newer = (a: number[], b: number[]) => {
  for (let i = 0; i < 3; i++) if (a[i]! !== b[i]!) return a[i]! > b[i]!;
  return false;
};

/**
 * O `codex.cmd` que o npm instala só chama o node com o codex.js do pacote. Achado o .js, o Codex roda direto pelo
 * node, sem o cmd.exe no meio (que interpretaria `&`, `|`, `%`… nos argumentos). null: não é um shim conhecido.
 */
export function resolveNpmShim(cmdFile: string): { command: string; args: string[] } | null {
  let text: string;
  try {
    text = readFileSync(cmdFile, "utf8").slice(0, 64 * 1024);
  } catch {
    return null;
  }
  // npm: "%dp0%\node_modules\@openai\codex\bin\codex.js" %*   ·   outros: "%~dp0\codex.js" %*
  const m = /"%~?dp0%?\\?([^"%*\r\n]+?\.[cm]?js)"\s*%\*/i.exec(text);
  if (!m) return null;
  const dir = dirname(cmdFile);
  const entry = join(dir, m[1]!);
  if (!existsSync(entry)) return null;
  const localNode = join(dir, "node.exe");
  return { command: existsSync(localNode) ? localNode : "node", args: [entry] };
}

/**
 * Como disparar o Codex sem shell. Um .exe vai direto; o shim do npm vira `node codex.js`; um .cmd desconhecido
 * passa pelo cmd.exe com cada argumento escapado (um anexo chamado `a&calc.png` não vira um segundo comando).
 */
export function codexSpawnSpec(exe: string, args: string[], platform: NodeJS.Platform = process.platform): { command: string; args: string[]; verbatim: boolean } {
  if (platform === "win32" && /\.(cmd|bat)$/i.test(exe)) {
    const shim = resolveNpmShim(exe);
    if (shim) return { command: shim.command, args: [...shim.args, ...args], verbatim: false };
  }
  return argvSpawnSpec(exe, args, platform);
}

function versionOf(exe: string): Promise<number[] | null> {
  return new Promise((resolve) => {
    let spec: ReturnType<typeof codexSpawnSpec>;
    try {
      spec = codexSpawnSpec(exe, ["--version"]);
    } catch {
      return resolve(null);
    }
    execFile(spec.command, spec.args, { timeout: 15_000, windowsHide: true, windowsVerbatimArguments: spec.verbatim }, (err, stdout) =>
      resolve(err ? null : parseCodexVersion(String(stdout))),
    );
  });
}

export interface CodexInstall {
  executable: string;
  version: string;
}

/** A versão mais nova instalada: modelos novos recusam CLIs antigos, e um computador costuma ter vários Codex. */
export async function findCodex(env: NodeJS.ProcessEnv = process.env): Promise<CodexInstall | null> {
  const found = await Promise.all(codexCandidates(env).map(async (exe) => ({ exe, v: await versionOf(exe) })));
  let best: { exe: string; v: number[] } | null = null;
  for (const f of found) if (f.v && (!best || newer(f.v, best.v))) best = { exe: f.exe, v: f.v };
  return best ? { executable: best.exe, version: best.v.join(".") } : null;
}

// ── Montar o comando ────────────────────────────────────────────────────

/** O Codex não tem as ferramentas do Claude: o que dá para escolher é o que o sandbox permite. */
/** A ferramenta deixa o agente mudar arquivos? `Bash(git diff:*)` e outros comandos só de leitura do git não contam:
 *  um Revisor que só lê não ganha escrita no sandbox do Codex por causa deles. */
function writes(tool: string): boolean {
  if (/^(Write|Edit|NotebookEdit)\b/.test(tool)) return true;
  if (tool === "Bash") return true;
  const m = /^Bash\((.*)\)$/.exec(tool);
  if (!m) return false;
  return !/^git (diff|status|log|show|blame|grep|ls-files|rev-parse)\b/.test(m[1]!.trim());
}

export function codexSandbox(node: AgentRunRequest["node"]): "read-only" | "workspace-write" {
  switch (node.permissionMode) {
    case "auto":
    case "acceptEdits":
      return "workspace-write";
    case "plan":
    case "manual": // o `codex exec` não tem como perguntar a ninguém: quem não pode perguntar só lê
      return "read-only";
    case "dontAsk":
      return node.allowedTools.some(writes) ? "workspace-write" : "read-only";
  }
}

/**
 * O tipo de sandbox do Windows configurado para o Codex. É a única coisa aproveitada da configuração pessoal:
 * sem ela, o Codex cai para somente leitura mesmo com `workspace-write`.
 */
export function windowsSandboxMode(configToml: string): "elevated" | "unelevated" {
  const section = /^\[windows\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(configToml)?.[1] ?? "";
  return /^\s*sandbox\s*=\s*"elevated"/m.test(section) ? "elevated" : "unelevated";
}

function readWindowsSandbox(env: NodeJS.ProcessEnv): "elevated" | "unelevated" {
  try {
    return windowsSandboxMode(readFileSync(join(codexHome(env), "config.toml"), "utf8"));
  } catch {
    return "unelevated";
  }
}

/** O prompt vai por stdin (`-`): sem problemas de quoting nem limite de linha de comando. */
const toml = (v: string) => JSON.stringify(v);
/** A variável de ambiente que leva o valor de um cabeçalho HTTP de um servidor MCP (o valor nunca vai na linha de comando). */
export const codexHeaderEnvName = (server: number, header: number) => `MALHA_MCP_${server}_HEADER_${header}`;

/**
 * Os servidores MCP como `-c mcp_servers.…`. Nenhum segredo vai aqui (a linha de comando aparece para qualquer
 * processo da máquina): os valores do ambiente vão no ambiente do processo (`env_vars`) e os cabeçalhos HTTP
 * (tokens, em geral) também, por `env_http_headers`, que diz ao Codex de qual variável ler cada um.
 */
export function codexMcpArgs(servers: McpServer[]): string[] {
  return servers.flatMap((s, i) => {
    const key = `mcp_servers.${s.name}`;
    // Ligar a ferramenta ao agente já é liberar: o Codex não pergunta (no exec ele recusaria)
    const approve = ["-c", `${key}.default_tools_approval_mode="approve"`];
    if (s.transport === "http") {
      const headers = Object.keys(s.headers);
      const fromEnv = headers.map((h, j) => `${toml(h)} = ${toml(codexHeaderEnvName(i, j))}`).join(", ");
      return [...approve, "-c", `${key}.url=${toml(s.url)}`, ...(headers.length ? ["-c", `${key}.env_http_headers={ ${fromEnv} }`] : [])];
    }
    const vars = Object.keys(s.env);
    return [
      ...approve,
      "-c",
      `${key}.command=${toml(s.command)}`,
      "-c",
      `${key}.args=[${s.args.map(toml).join(", ")}]`,
      ...(vars.length ? ["-c", `${key}.env_vars=[${vars.map(toml).join(", ")}]`] : []),
    ];
  });
}
/** O ambiente do Codex com os segredos dos servidores MCP: o `env` dos stdio (pelo `env_vars`) e os cabeçalhos HTTP. */
export const codexMcpEnv = (servers: McpServer[]): Record<string, string> =>
  Object.assign(
    {},
    ...servers.map((s, i) =>
      s.transport === "stdio" ? s.env : Object.fromEntries(Object.values(s.headers).map((v, j) => [codexHeaderEnvName(i, j), v])),
    ),
  );

/** O esforço no formato do Codex: ele não tem "max", o mais alto é "xhigh". */
export const codexEffort = (e: string | undefined): string | undefined => (e === "max" ? "xhigh" : e);

export function buildCodexArgs(req: AgentRunRequest, model: string | undefined, schemaFile?: string, windowsSandbox?: "elevated" | "unelevated"): string[] {
  const effort = codexEffort(req.node.effort);
  const common = [
    "--json",
    "--skip-git-repo-check",
    "--ignore-user-config",
    ...(model ? ["-m", model] : []),
    ...(effort ? ["-c", `model_reasoning_effort="${effort}"`] : []),
    // Compacta a conversa perto de 150 mil tokens (o padrão espera quase encher: cada mensagem relê tudo).
    "-c",
    `model_auto_compact_token_limit=${CODEX_COMPACT_TOKENS}`,
    ...codexMcpArgs(req.mcpServers ?? []),
    // Instruções lidas de outra pasta (revisão de código de outra pessoa): o Codex não lê o AGENTS.md da cópia.
    ...(req.instructionsFrom !== undefined && req.instructionsFrom !== req.cwd ? ["-c", "project_doc_max_bytes=0"] : []),
  ];
  // `exec resume` não aceita --sandbox: a política vai como configuração.
  const sandbox = ["-c", `sandbox_mode="${codexSandbox(req.node)}"`, ...(windowsSandbox ? ["-c", `windows.sandbox="${windowsSandbox}"`] : [])];
  const schema = schemaFile ? ["--output-schema", schemaFile] : [];
  // Imagens anexadas vão junto com o pedido; os outros arquivos o agente lê pelo caminho (o sandbox deixa ler).
  const images = (req.attachments ?? []).filter((a) => a.kind === "image").flatMap((a) => ["-i", a.path]);
  const resume = req.session?.resume;
  if (resume) return ["exec", "resume", ...common, ...sandbox, ...schema, ...images, resume, "-"];
  return ["exec", ...common, ...sandbox, ...schema, ...images, ...(req.session ? [] : ["--ephemeral"]), "-"];
}

/**
 * No Windows, um comando no sandbox pode levar mais de 10 s para iniciar; o Codex devolve o controle antes de ele
 * terminar, e um agente apressado diz que fez o que ainda não aconteceu (o processo morre ao fim do turno).
 */
const CONFIRM_RULE = "Regra: comandos podem demorar para iniciar. Espere cada comando terminar e confira o resultado (leia o arquivo, veja a saída) antes de dizer que terminou; nunca diga que fez algo que não confirmou.";

/** Na primeira mensagem, o papel do agente vai junto com o pedido; ao continuar uma sessão ele já o conhece. */
export function buildCodexPrompt(req: AgentRunRequest): string {
  if (req.session?.resume) return req.prompt;
  const { role, systemPrompt } = req.node;
  return `Seu papel: ${role}.\n${systemPrompt}\n${CONFIRM_RULE}\n\n${req.prompt}`;
}

// ── Ler a saída ─────────────────────────────────────────────────────────

export interface ParsedCodexLine {
  progress: AgentProgress[];
  threadId?: string;
  /** Texto de uma mensagem do agente (a última é a resposta). */
  message?: string;
  done?: boolean;
  /** Tokens deste turno (vêm no turn.completed). */
  usage?: TokenUsage;
  error?: string;
}

/** O PowerShell que o Codex usa por fora só atrapalha a leitura: mostra o comando de dentro. */
export function shortCommand(command: string): string {
  const m = /powershell(?:\.exe)?"?\s+-Command\s+(["'])([\s\S]*)\1\s*$/i.exec(command);
  const inner = m ? m[2]! : command;
  const one = inner.replace(/\s+/g, " ").trim();
  return one.length > 160 ? `${one.slice(0, 160)}…` : one;
}

/** O erro da API vem como JSON dentro de uma string: tira a mensagem de dentro. */
export function explainCodexError(raw: string): string {
  let text = raw;
  try {
    const j = JSON.parse(raw) as { error?: { message?: string } };
    if (j.error?.message) text = j.error.message;
  } catch {
    // já é texto
  }
  if (/not supported when using Codex with a ChatGPT account/i.test(text)) return `${text} Escolha outro modelo: o seu plano não inclui este.`;
  if (/requires a newer version of Codex/i.test(text)) return `${text} Atualize o app Codex ou rode: npm install -g @openai/codex`;
  return text;
}

export function parseCodexLine(line: string): ParsedCodexLine {
  const out: ParsedCodexLine = { progress: [] };
  let e: { type?: string; thread_id?: string; message?: string; error?: { message?: string }; item?: Record<string, unknown>; usage?: unknown };
  try {
    e = JSON.parse(line);
  } catch {
    return out;
  }
  switch (e.type) {
    case "thread.started":
      out.threadId = e.thread_id;
      break;
    case "turn.completed": {
      out.done = true;
      const usage = codexUsage(e.usage);
      if (usage) out.usage = usage;
      break;
    }
    case "turn.failed":
      out.error = explainCodexError(e.error?.message ?? "o Codex parou sem dizer por quê");
      break;
    case "error":
      out.error = explainCodexError(e.message ?? "erro do Codex");
      break;
    case "item.started": {
      const item = e.item ?? {};
      if (item.type === "command_execution" && typeof item.command === "string") out.progress.push({ kind: "tool", text: `Bash ${shortCommand(item.command)}` });
      break;
    }
    case "item.completed": {
      const item = e.item ?? {};
      if (item.type === "agent_message" && typeof item.text === "string") {
        out.message = item.text;
        out.progress.push({ kind: "text", text: item.text });
      } else if (item.type === "file_change" && Array.isArray(item.changes)) {
        for (const c of item.changes as Array<{ path?: string; kind?: string }>) out.progress.push({ kind: "tool", text: `Edit ${c.path ?? ""}`.trim() });
      } else if (item.type === "web_search" && typeof item.query === "string") {
        out.progress.push({ kind: "tool", text: `WebSearch ${item.query}` });
      }
      break;
    }
  }
  return out;
}

// ── App server: conta, limites e modelos ────────────────────────────────

export interface CodexModel {
  id: string;
  name: string;
  description: string;
  isDefault: boolean;
  /** Os níveis de esforço que o modelo aceita (ausente: o Codex não disse). */
  efforts?: Array<"low" | "medium" | "high" | "xhigh">;
  /** O nível usado quando nada é escolhido. */
  defaultEffort?: "low" | "medium" | "high" | "xhigh";
}

export interface CodexLimitWindow {
  /** Duração da janela: 300 = 5 horas, 10080 = semana, 43200 = 30 dias. */
  minutes: number | null;
  usedPercent: number;
  /** ISO 8601. */
  resetsAt: string | null;
}

export interface CodexStatus {
  signedIn: boolean;
  /** "chatgpt" = assinatura; "apikey" = chave de API. */
  authType: string | null;
  plan: string | null;
  windows: CodexLimitWindow[];
  models: CodexModel[];
}

interface RawWindow {
  usedPercent?: number;
  windowDurationMins?: number | null;
  resetsAt?: number | null;
}

/** Os formatos do app server, sem depender de ter um Codex rodando (para testar). */
export function toCodexStatus(account: unknown, limits: unknown, models: unknown): CodexStatus {
  const a = (account as { account?: { type?: string; planType?: string } | null } | null)?.account ?? null;
  const rate = (limits as { rateLimits?: { primary?: RawWindow | null; secondary?: RawWindow | null; planType?: string } } | null)?.rateLimits;
  type RawModel = {
    id?: string;
    displayName?: string;
    description?: string;
    hidden?: boolean;
    isDefault?: boolean;
    supportedReasoningEfforts?: Array<{ reasoningEffort?: string } | string>;
    defaultReasoningEffort?: string;
  };
  const list = (models as { data?: RawModel[] } | null)?.data ?? [];
  // Os níveis que o modelo aceita, só os que o Malha conhece ("minimal"/"none" ficam de fora)
  const LEVELS = ["low", "medium", "high", "xhigh"] as const;
  const efforts = (m: RawModel) => {
    const raw = (m.supportedReasoningEfforts ?? []).map((e) => (typeof e === "string" ? e : e.reasoningEffort)).filter((e): e is string => !!e);
    const known = LEVELS.filter((e) => raw.includes(e));
    const def = LEVELS.find((e) => e === m.defaultReasoningEffort);
    return { ...(known.length ? { efforts: known } : {}), ...(def ? { defaultEffort: def } : {}) };
  };
  const windows = [rate?.primary, rate?.secondary]
    .filter((w): w is RawWindow => !!w)
    .map((w) => ({
      minutes: w.windowDurationMins ?? null,
      usedPercent: w.usedPercent ?? 0,
      resetsAt: w.resetsAt ? new Date(w.resetsAt * 1000).toISOString() : null,
    }));
  return {
    signedIn: a !== null,
    authType: a?.type ?? null,
    plan: a?.planType ?? rate?.planType ?? null,
    windows,
    models: list.filter((m) => m.id && !m.hidden).map((m) => ({ id: m.id!, name: m.displayName ?? m.id!, description: m.description ?? "", isDefault: m.isDefault === true, ...efforts(m) })),
  };
}

/** Pergunta ao app server do Codex (JSON-RPC por stdio) quem está logado, os limites do plano e os modelos. Não gasta nada. */
export function readCodexStatus(executable: string, timeoutMs = 20_000): Promise<CodexStatus> {
  return new Promise((resolve, reject) => {
    const spec = codexSpawnSpec(executable, ["app-server"]);
    const child = spawn(spec.command, spec.args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true, windowsVerbatimArguments: spec.verbatim });
    const results: Record<number, unknown> = {};
    let buffer = "";
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      killTree(child);
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new Error("o Codex não respondeu a tempo"))), timeoutMs);
    const send = (m: unknown) => child.stdin.write(`${JSON.stringify(m)}\n`);
    child.on("error", (err) => finish(() => reject(err)));
    child.stdin.on("error", () => undefined);
    child.stdout.on("data", (d: Buffer) => {
      buffer += d.toString("utf8");
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        let m: { id?: number; result?: unknown };
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        if (m.id === 1) {
          send({ method: "initialized" });
          send({ id: 2, method: "account/read", params: {} });
          send({ id: 3, method: "account/rateLimits/read" });
          send({ id: 4, method: "model/list", params: {} });
        } else if (m.id !== undefined && m.id >= 2 && m.id <= 4) {
          results[m.id] = m.result ?? null;
          if (2 in results && 3 in results && 4 in results) finish(() => resolve(toCodexStatus(results[2], results[3], results[4])));
        }
      }
    });
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "malha", version: "0.2.0" } } });
  });
}

// ── O runner ────────────────────────────────────────────────────────────

/** Teto de uma linha do `--json` sem quebra. */
const MAX_LINE = 16 * 1024 * 1024;

/**
 * Depois que o Codex sai, mata o que os comandos dele deixaram rodando e seguraria a pasta. Fora do Windows ele é
 * líder de um grupo de processos, que sobrevive a ele; no Windows os órfãos já não são alcançáveis pela árvore.
 */
function killLeftovers(pid: number | undefined): void {
  if (pid === undefined || process.platform === "win32") return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // nenhum processo sobrou no grupo (o normal)
  }
}

export class CodexRunner implements AgentRunner {
  private install: Promise<string> | undefined;
  private fallbackModel: Promise<string | undefined> | undefined;

  constructor(private readonly opts: CodexRunnerOptions = {}) {}

  private executable(): Promise<string> {
    if (this.opts.executable) return Promise.resolve(this.opts.executable);
    this.install ??= findCodex().then((c) => {
      if (!c) throw new Error("não encontrei o Codex neste computador: instale o app Codex ou rode npm install -g @openai/codex");
      return c.executable;
    });
    return this.install;
  }

  /** Sem a configuração pessoal, o padrão sai da conta: o modelo que o Codex marca como padrão para ela. */
  private model(req: AgentRunRequest, exe: string): Promise<string | undefined> {
    const chosen = req.node.model ?? this.opts.defaultModel;
    if (chosen) return Promise.resolve(chosen);
    this.fallbackModel ??= readCodexStatus(exe)
      .then((s) => (s.models.find((m) => m.isDefault) ?? s.models[0])?.id)
      .catch(() => undefined);
    return this.fallbackModel;
  }

  async run(req: AgentRunRequest): Promise<AgentRunResult> {
    if (req.tools?.length) throw new Error("agentes do Codex ainda não chamam outros blocos: use um agente do Claude para isso");
    const exe = await this.executable();
    const model = await this.model(req, exe);

    let schemaDir: string | undefined;
    let schemaFile: string | undefined;
    if (req.node.outputSchema) {
      schemaDir = mkdtempSync(join(tmpdir(), "malha-codex-"));
      schemaFile = join(schemaDir, "schema.json");
      writeFileSync(schemaFile, JSON.stringify(req.node.outputSchema));
    }
    const cleanup = () => {
      if (schemaDir) rmSync(schemaDir, { recursive: true, force: true });
    };

    const windowsSandbox = process.platform === "win32" ? readWindowsSandbox(process.env) : undefined;
    let spec: ReturnType<typeof codexSpawnSpec>;
    try {
      // Sem shell: caminhos de anexos e valores de -c chegam ao Codex como estão (nada é interpretado pelo cmd.exe)
      spec = codexSpawnSpec(exe, buildCodexArgs(req, model, schemaFile, windowsSandbox));
    } catch (err) {
      cleanup();
      throw err;
    }

    return new Promise<AgentRunResult>((resolve, reject) => {
      const child = spawn(spec.command, spec.args, {
        cwd: req.cwd,
        // Os segredos dos servidores MCP vão pelo ambiente (env_vars e env_http_headers dizem ao Codex onde ler)
        ...(req.mcpServers?.length ? { env: { ...process.env, ...codexMcpEnv(req.mcpServers) } } : {}),
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        windowsVerbatimArguments: spec.verbatim,
        detached: process.platform !== "win32",
      });
      let aborted = false;
      const onAbort = () => {
        aborted = true;
        killTree(child);
      };
      if (req.signal?.aborted) onAbort();
      else req.signal?.addEventListener("abort", onAbort, { once: true });

      let buffer = "";
      let stderr = "";
      let threadId: string | undefined = req.session?.resume;
      let text = "";
      let done = false;
      let error: string | undefined;
      let usage: TokenUsage | undefined;
      const handle = (line: string) => {
        if (!line.trim()) return;
        const p = parseCodexLine(line);
        for (const s of p.progress) req.onProgress?.(s);
        if (p.threadId) threadId = p.threadId;
        if (p.message !== undefined) text = p.message;
        if (p.done) done = true;
        if (p.usage) usage = addUsage(usage, p.usage);
        if (p.error) error = p.error;
      };
      let overflow = false;
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (d: string) => {
        if (overflow) return;
        buffer += d;
        let nl: number;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          handle(buffer.slice(0, nl));
          buffer = buffer.slice(nl + 1);
        }
        // Uma linha sem fim é saída quebrada: para a etapa em vez de esgotar a memória.
        if (buffer.length > MAX_LINE) {
          overflow = true;
          buffer = "";
          killTree(child);
        }
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (d: string) => (stderr = (stderr + d).slice(-2000)));
      child.on("error", (err) => {
        cleanup();
        reject(err);
      });
      child.on("close", (code) => {
        req.signal?.removeEventListener("abort", onAbort);
        cleanup();
        killLeftovers(child.pid);
        if (aborted) return reject(new Error("execução cancelada"));
        if (overflow) return reject(new Error(`o Codex mandou uma linha de saída com mais de ${MAX_LINE / 1024 / 1024} MB sem quebra; a etapa foi interrompida`));
        handle(buffer);
        if (error) return reject(new Error(error));
        if (!done) return reject(new Error(`o Codex saiu com código ${code} sem terminar.\n${stderr}`.trim()));
        let output: unknown = { text };
        if (req.node.outputSchema) {
          try {
            output = JSON.parse(text);
          } catch {
            return reject(new Error("o nó exige saída estruturada, mas o Codex não devolveu um JSON válido"));
          }
        }
        // Na assinatura não há custo por execução: o que conta são os limites do plano.
        resolve({ output, text, costUsd: 0, ...(usage ? { usage } : {}), ...(threadId ? { sessionId: threadId } : {}) });
      });
      child.stdin.on("error", () => undefined);
      child.stdin.end(buildCodexPrompt(req));
    });
  }
}

/** Pasta onde o Codex guarda as sessões (e o login). */
export const codexHome = (env: NodeJS.ProcessEnv = process.env) => env["CODEX_HOME"] ?? join(homedir(), ".codex");
