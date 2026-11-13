import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { killTree, progressFromBlocks, summarizeToolInput } from "@malha/engine";
import type { AgentProgress, AgentRunRequest, AgentRunResult, AgentRunner, McpServer } from "@malha/engine/types";

/** Libera todas as ferramentas de um servidor MCP. */
const mcpToolPattern = (server: string) => `mcp__${server}`;

// Runner que dispara o Claude Code em modo headless (`claude -p`), usando o login
// que já existe na máquina. Uso PESSOAL/dev: o produto vendido precisa de API key
// do cliente (runner agent-sdk), não da assinatura.

export interface ClaudeCliRunnerOptions {
  /** Caminho/nome do executável. Padrão: "claude" (um .exe nativo no Windows). */
  executable?: string;
  /** Modelo usado quando o nó não define um. */
  defaultModel?: string;
}

/** Ferramentas liberadas no modo automático. */
export const AUTO_TOOLS = ["Read", "Glob", "Grep", "Edit", "Write", "NotebookEdit", "Bash", "WebFetch", "WebSearch", "Task", "TodoWrite"];

/**
 * Traduz um nó agente em argumentos do CLI. O prompt NÃO entra aqui: vai por stdin
 * (evita problemas de quoting e o limite de tamanho da linha de comando no Windows).
 *
 * Política de segurança: `allowedTools` vazio significa SEM ferramentas
 * (`--tools ""`), nunca "todas". Cada nó precisa listar o que pode usar.
 * `maxTurns` vira `--max-turns` (a flag existe, só não aparece no `--help`).
 */
/** As pastas dos anexos, sem repetir: o agente pode ler fora da pasta de trabalho só nelas. */
export function attachmentDirs(req: AgentRunRequest): string[] {
  return [...new Set((req.attachments ?? []).map((a) => dirname(a.path)))];
}

/** A configuração MCP no formato do Claude Code (`--mcp-config`). */
export function claudeMcpConfig(servers: McpServer[]): { mcpServers: Record<string, unknown> } {
  return {
    mcpServers: Object.fromEntries(
      servers.map((s) => [s.name, s.transport === "stdio" ? { type: "stdio", command: s.command, args: s.args, env: s.env } : { type: "http", url: s.url, headers: s.headers }]),
    ),
  };
}

function writeMcpConfig(servers: McpServer[]): string {
  const dir = mkdtempSync(join(tmpdir(), "malha-mcp-"));
  const file = join(dir, "mcp.json");
  writeFileSync(file, JSON.stringify(claudeMcpConfig(servers)), { mode: 0o600 });
  return file;
}

export function buildClaudeArgs(req: AgentRunRequest, defaultModel?: string, mcpConfigFile?: string): string[] {
  const { node } = req;
  // stream-json + verbose: uma linha JSON por mensagem completa (sem tokens parciais) e, no fim, a linha `result`.
  // --strict-mcp-config sem --mcp-config: nenhum servidor MCP do usuário (nem do projeto) entra no agente.
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--strict-mcp-config"];
  // Só as ferramentas externas ligadas a este agente (e ligar é liberar: todas as ferramentas delas)
  const mcp = (req.mcpServers ?? []).map((s) => mcpToolPattern(s.name));
  if (mcpConfigFile && mcp.length) args.push("--mcp-config", mcpConfigFile);
  // Sessão só é gravada quando o pedido quer memória (modo conversa); aí continua a anterior, se houver.
  if (!req.session) args.push("--no-session-persistence");
  else if (req.session.resume) args.push("--resume", req.session.resume);

  const model = node.model ?? defaultModel;
  if (model) args.push("--model", model);
  if (node.effort) args.push("--effort", node.effort);

  args.push("--append-system-prompt", `Seu papel: ${node.role}.\n${node.systemPrompt}`);
  if (node.permissionMode === "auto") {
    // Automático: libera tudo sem perguntar (edições + qualquer ferramenta), sem pular a checagem de segurança do CLI.
    args.push("--permission-mode", "acceptEdits", "--allowed-tools", ...AUTO_TOOLS, ...mcp);
  } else {
    // "manual" sem ninguém para responder (o CLI não pergunta): o padrão do Claude Code, que nega o não liberado.
    args.push("--permission-mode", node.permissionMode === "manual" ? "default" : node.permissionMode);
    // Anexos: ler é sempre liberado, senão o agente não vê o que veio com a tarefa.
    const tools = req.attachments?.length && !node.allowedTools.includes("Read") ? [...node.allowedTools, "Read"] : node.allowedTools;
    if (tools.length === 0) args.push("--tools", "");
    else args.push("--allowed-tools", ...tools);
    if (mcp.length) args.push("--allowed-tools", ...mcp);
  }
  for (const dir of attachmentDirs(req)) args.push("--add-dir", dir);

  if (node.outputSchema) args.push("--json-schema", JSON.stringify(node.outputSchema));
  if (node.maxTurns) args.push("--max-turns", String(node.maxTurns));

  if (req.budgetRemainingUsd !== undefined && req.budgetRemainingUsd > 0) {
    args.push("--max-budget-usd", req.budgetRemainingUsd.toFixed(4));
  }
  return args;
}

interface ClaudeJsonResult {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  structured_output?: unknown;
  total_cost_usd?: number;
  num_turns?: number;
  session_id?: string;
}

// Os passos do agente (texto e ferramentas) são extraídos pelo engine, igual para todos os runners.
export { summarizeToolInput };

export interface ParsedStreamLine {
  progress: AgentProgress[];
  result?: ClaudeJsonResult;
}

/** Interpreta uma linha do `stream-json`: passos visíveis do agente e/ou o resultado final. */
export function parseStreamLine(line: string): ParsedStreamLine {
  const empty: ParsedStreamLine = { progress: [] };
  let msg: { type?: string; message?: { content?: unknown } } & ClaudeJsonResult;
  try {
    msg = JSON.parse(line);
  } catch {
    return empty;
  }
  if (msg.type === "result") return { progress: [], result: msg };
  if (msg.type !== "assistant") return empty;
  return { progress: progressFromBlocks(msg.message?.content) };
}

/** Interpreta o JSON final (a linha `result` do stream, igual ao de `--output-format json`). */
export function parseClaudeResult(res: ClaudeJsonResult, expectsStructured: boolean): AgentRunResult {
  if (res.subtype === "error_max_turns") {
    throw new Error(`o agente atingiu o limite de ${res.num_turns ?? "?"} turnos sem terminar (aumente "Máx. de turnos" no nó)`);
  }
  if (res.is_error || (res.subtype && res.subtype !== "success")) {
    throw new Error(`claude terminou com ${res.subtype ?? "erro"}: ${res.result ?? "(sem mensagem)"}`);
  }
  const text = res.result ?? "";
  let output: unknown;
  if (expectsStructured) {
    if (res.structured_output === undefined || res.structured_output === null) {
      throw new Error("o nó exige saída estruturada, mas o claude não devolveu `structured_output`");
    }
    output = res.structured_output;
  } else {
    output = { text };
  }
  return { output, text, costUsd: res.total_cost_usd ?? 0, turns: res.num_turns, ...(res.session_id ? { sessionId: res.session_id } : {}) };
}

/**
 * O agente só tem as ferramentas do nó: nada dos conectores da conta claude.ai de quem está logado (e-mail,
 * documentos…), que o Claude Code carregaria sozinho com o login pessoal.
 */
export function agentEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...base, ENABLE_CLAUDEAI_MCP_SERVERS: "false" };
}

export class ClaudeCliRunner implements AgentRunner {
  constructor(private readonly opts: ClaudeCliRunnerOptions = {}) {}

  run(req: AgentRunRequest): Promise<AgentRunResult> {
    if (req.tools?.length) {
      return Promise.reject(new Error("o Claude Code em modo headless não oferece chamadas entre agentes; use o Agent SDK para este nó"));
    }
    // A configuração MCP vai num arquivo temporário (os segredos não aparecem na linha de comando)
    const mcpFile = req.mcpServers?.length ? writeMcpConfig(req.mcpServers) : undefined;
    const args = buildClaudeArgs(req, this.opts.defaultModel, mcpFile);
    const cleanup = () => mcpFile && rmSync(dirname(mcpFile), { recursive: true, force: true });
    return new Promise<AgentRunResult>((resolve, reject) => {
      const child = spawn(this.opts.executable ?? "claude", args, {
        cwd: req.cwd,
        env: agentEnv(process.env),
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        detached: process.platform !== "win32", // líder de grupo, para cancelar matar também os filhos
      });
      // Cancelar mata a árvore: o claude lança processos (as ferramentas dele) que, órfãos, prenderiam a pasta de trabalho.
      let aborted = false;
      const onAbort = () => {
        aborted = true;
        killTree(child);
      };
      if (req.signal?.aborted) onAbort();
      else req.signal?.addEventListener("abort", onAbort, { once: true });
      let buffer = "";
      let stderr = "";
      let tail = ""; // últimas linhas não reconhecidas, para mensagem de erro
      let result: ClaudeJsonResult | undefined;

      const handleLine = (line: string) => {
        if (!line.trim()) return;
        const parsed = parseStreamLine(line);
        for (const p of parsed.progress) req.onProgress?.(p);
        if (parsed.result) result = parsed.result;
        else if (!parsed.progress.length) tail = line.slice(0, 500);
      };

      child.stdout.on("data", (d: Buffer) => {
        buffer += d.toString("utf8");
        let nl: number;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          handleLine(buffer.slice(0, nl));
          buffer = buffer.slice(nl + 1);
        }
      });
      child.stderr.on("data", (d: Buffer) => (stderr += d));
      child.on("error", reject);
      child.on("close", (code) => {
        req.signal?.removeEventListener("abort", onAbort);
        if (aborted) return reject(new Error("execução cancelada"));
        handleLine(buffer); // última linha, se veio sem quebra no fim

        // Mesmo com exit != 0 o claude costuma imprimir um `result` com a causa (ex.: orçamento estourado).
        if (!result) {
          return reject(new Error(`claude saiu com código ${code} sem resultado.\n${stderr || tail}`.trim()));
        }
        try {
          resolve(parseClaudeResult(result, req.node.outputSchema !== undefined));
        } catch (e) {
          reject(e);
        }
      });
      child.stdin.on("error", () => {
        /* o processo pode morrer antes de ler o prompt; o erro real vem no "close" */
      });
      child.stdin.end(req.prompt);
    }).finally(cleanup);
  }
}
