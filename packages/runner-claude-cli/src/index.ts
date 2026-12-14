import { closeSync, mkdtempSync, openSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { spawn } from "node:child_process";
import { claudeUsage, COMPACT_ENV, draftStream, explainCompactThrash, killTree, progressFromBlocks, progressFromSystem, summarizeToolInput } from "@malha/engine";
import type { AgentProgress, AgentRunRequest, AgentRunResult, AgentRunner, McpServer } from "@malha/engine/types";

/** Libera todas as ferramentas de um servidor MCP. */
const mcpToolPattern = (server: string) => `mcp__${server}`;

// Runner que dispara o Claude Code em modo headless (`claude -p`), usando o login
// que a pessoa já fez nele (a fonte de IA "Claude Code instalado"). O Malha não lê nem guarda esse login.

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

/** Teto das instruções do repositório no prompt de cada etapa (um CLAUDE.md enorme não pode tomar o contexto). */
export const REPO_INSTRUCTIONS_MAX = 40_000;

/** Lê até `max` caracteres de um arquivo de dentro de `root` (um link para fora da pasta não vale). */
function readInside(root: string, file: string, max: number): string {
  let fd: number | undefined;
  try {
    const real = realpathSync(file);
    const rel = relative(root, real);
    if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) || !statSync(real).isFile()) return "";
    fd = openSync(real, "r");
    const buf = Buffer.alloc(max * 4); // UTF-8: até 4 bytes por caractere
    const n = readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).toString("utf8").trim();
  } catch {
    return ""; // não existe (o normal) ou não dá para ler: segue sem
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * As instruções do repositório (CLAUDE.md e .claude/CLAUDE.md da pasta da etapa). O Claude Code roda sem nenhuma
 * fonte de configuração (o `.claude/settings.json` de um repositório traria hooks que rodam comandos sem perguntar,
 * ferramentas liberadas além das do nó e variáveis de ambiente) e, assim, não lê o CLAUDE.md: quem lê somos nós.
 */
export function readRepoInstructions(cwd: string, max = REPO_INSTRUCTIONS_MAX): string {
  let root: string;
  try {
    root = realpathSync(cwd);
  } catch {
    return "";
  }
  const text = ["CLAUDE.md", join(".claude", "CLAUDE.md")]
    .map((f) => readInside(root, join(root, f), max))
    .filter(Boolean)
    .join("\n\n");
  return text.length > max ? `${text.slice(0, max)}\n[… cortado: as instruções passam de ${max} caracteres]` : text;
}

/** O papel do nó e, se houver, as instruções do repositório. */
export function claudeSystemPrompt(node: AgentRunRequest["node"], instructions = ""): string {
  const role = `Seu papel: ${node.role}.\n${node.systemPrompt}`;
  return instructions ? `${role}\n\nInstruções do repositório (CLAUDE.md):\n${instructions}` : role;
}

/** Os nomes das ferramentas embutidas de uma lista de permissões ("Bash(npm test *)" → "Bash"), sem as externas. */
export function builtInToolNames(list: string[]): string[] {
  return [...new Set(list.filter((t) => !t.startsWith("mcp__")).map((t) => t.replace(/\(.*$/s, "").trim()).filter(Boolean))];
}

/**
 * Economia de tokens (medido: uma etapa simples caiu de ~30 mil para ~5 mil tokens de entrada):
 * - `--tools` com só as ferramentas da etapa: sem isso, o Claude Code manda a definição de TODAS (`--allowed-tools`
 *   só libera, não tira);
 * - `--setting-sources ""`: nenhuma configuração (nem a pessoal, nem a do repositório: hooks de um
 *   `.claude/settings.json` rodariam comandos sem perguntar); as instruções do CLAUDE.md entram pelo prompt;
 * - `--exclude-dynamic-system-prompt-sections`: pasta, git e ambiente saem do prompt de sistema, que fica igual entre
 *   worktrees e execuções (o cache passa a valer entre elas);
 * - etapa sem nenhuma ferramenta (só escreve texto): prompt mínimo em vez do prompt inteiro do Claude Code (~700 tokens).
 */
/**
 * `systemPromptFile`: o papel + as instruções do repositório num arquivo (o CLAUDE.md pode ser grande demais para a
 * linha de comando do Windows); sem ele, só o papel vai direto como argumento.
 */
export function buildClaudeArgs(req: AgentRunRequest, defaultModel?: string, mcpConfigFile?: string, systemPromptFile?: string): string[] {
  const { node } = req;
  // stream-json + verbose: uma linha JSON por mensagem completa (sem tokens parciais) e, no fim, a linha `result`.
  // --strict-mcp-config sem --mcp-config: nenhum servidor MCP do usuário (nem do projeto) entra no agente.
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--strict-mcp-config"];
  // Quem mostra a resposta aparecendo recebe também os pedaços do modelo enquanto ele escreve.
  if (req.onDraft) args.push("--include-partial-messages");
  // Só as ferramentas externas ligadas a este agente (e ligar é liberar: todas as ferramentas delas)
  const mcp = (req.mcpServers ?? []).map((s) => mcpToolPattern(s.name));
  if (mcpConfigFile && mcp.length) args.push("--mcp-config", mcpConfigFile);
  // Sessão só é gravada quando o pedido quer memória (modo conversa); aí continua a anterior, se houver.
  if (!req.session) args.push("--no-session-persistence");
  else if (req.session.resume) args.push("--resume", req.session.resume);

  const model = node.model ?? defaultModel;
  if (model) args.push("--model", model);
  if (node.effort) args.push("--effort", node.effort);

  // Nenhuma fonte de configuração: nada de hooks, permissões ou variáveis vindas do repositório ou da máquina.
  args.push("--setting-sources", "");
  const prompt = systemPromptFile ? { flag: "-file", value: systemPromptFile } : { flag: "", value: claudeSystemPrompt(node) };
  const append = [`--append-system-prompt${prompt.flag}`, prompt.value, "--exclude-dynamic-system-prompt-sections"];
  if (node.permissionMode === "auto") {
    // Automático: libera tudo sem perguntar (edições + qualquer ferramenta), sem pular a checagem de segurança do CLI.
    args.push(...append);
    const auto = req.plugins?.length ? [...AUTO_TOOLS, "Skill"] : AUTO_TOOLS;
    args.push("--permission-mode", "acceptEdits", "--tools", ...auto, "--allowed-tools", ...auto, ...mcp);
  } else {
    // Anexos: ler é sempre liberado, senão o agente não vê o que veio com a tarefa.
    const withRead = req.attachments?.length && !node.allowedTools.includes("Read") ? [...node.allowedTools, "Read"] : node.allowedTools;
    const tools = req.plugins?.length && !withRead.includes("Skill") ? [...withRead, "Skill"] : withRead;
    const names = builtInToolNames(tools);
    // Sem ferramenta nenhuma, a etapa só escreve: o prompt do Claude Code (feito para mexer em arquivos) sobra
    if (names.length === 0 && mcp.length === 0) args.push(`--system-prompt${prompt.flag}`, prompt.value);
    else args.push(...append);
    // "manual" sem ninguém para responder (o CLI não pergunta): o padrão do Claude Code, que nega o não liberado.
    args.push("--permission-mode", node.permissionMode === "manual" ? "default" : node.permissionMode);
    if (names.length === 0) args.push("--tools", "");
    else args.push("--tools", ...names, "--allowed-tools", ...tools);
    if (mcp.length) args.push("--allowed-tools", ...mcp);
  }
  for (const dir of attachmentDirs(req)) args.push("--add-dir", dir);
  // Skills ligadas a este agente: cada uma é um plugin local montado pelo app.
  for (const dir of req.plugins ?? []) args.push("--plugin-dir", dir);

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
  usage?: unknown;
  modelUsage?: unknown;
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
  // A conversa compactada (o Claude Code resumiu o começo para caber): um passo visível.
  const compact = progressFromSystem(msg);
  if (compact) return { progress: [compact] };
  if (msg.type !== "assistant") return empty;
  return { progress: progressFromBlocks(msg.message?.content) };
}

/** Interpreta o JSON final (a linha `result` do stream, igual ao de `--output-format json`). */
export function parseClaudeResult(res: ClaudeJsonResult, expectsStructured: boolean): AgentRunResult {
  if (res.subtype === "error_max_turns") {
    throw new Error(`o agente atingiu o limite de ${res.num_turns ?? "?"} turnos sem terminar (aumente "Máx. de turnos" no nó)`);
  }
  if (res.is_error || (res.subtype && res.subtype !== "success")) {
    const thrash = explainCompactThrash(res.result ?? "");
    if (thrash) throw new Error(thrash);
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
  const usage = claudeUsage(res.usage, res.modelUsage);
  return { output, text, costUsd: res.total_cost_usd ?? 0, ...(usage ? { usage } : {}), turns: res.num_turns, ...(res.session_id ? { sessionId: res.session_id } : {}) };
}

/**
 * O agente só tem as ferramentas do nó: nada dos conectores da conta claude.ai de quem está logado (e-mail,
 * documentos…), que o Claude Code carregaria sozinho com o login pessoal.
 */
export function agentEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...base, ENABLE_CLAUDEAI_MCP_SERVERS: "false", ...COMPACT_ENV };
}

/**
 * Os argumentos do CLI e os arquivos temporários que eles citam: a configuração MCP (os segredos não aparecem na
 * linha de comando) e o prompt de sistema quando o repositório tem CLAUDE.md. `cleanup` apaga tudo.
 */
export function prepareClaudeArgs(req: AgentRunRequest, defaultModel?: string): { args: string[]; cleanup: () => void } {
  const instructions = readRepoInstructions(req.instructionsFrom ?? req.cwd);
  const servers = req.mcpServers ?? [];
  if (!instructions && !servers.length) return { args: buildClaudeArgs(req, defaultModel), cleanup: () => undefined };
  const dir = mkdtempSync(join(tmpdir(), "malha-claude-"));
  let mcpFile: string | undefined;
  let promptFile: string | undefined;
  if (servers.length) {
    mcpFile = join(dir, "mcp.json");
    writeFileSync(mcpFile, JSON.stringify(claudeMcpConfig(servers)), { mode: 0o600 });
  }
  if (instructions) {
    promptFile = join(dir, "system-prompt.md");
    writeFileSync(promptFile, claudeSystemPrompt(req.node, instructions), { mode: 0o600 });
  }
  return { args: buildClaudeArgs(req, defaultModel, mcpFile, promptFile), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Uma linha do stream-json sem quebra passando disto é saída quebrada: a etapa para em vez de esgotar a memória. */
export const MAX_STREAM_LINE = 16 * 1024 * 1024;
/** Do stderr, só o fim interessa (vai na mensagem de erro). */
const MAX_STDERR = 64 * 1024;

/**
 * Depois que o claude sai, mata o que as ferramentas dele deixaram rodando (um servidor, um watcher), que
 * seguraria a pasta de trabalho. Fora do Windows o claude é líder de um grupo de processos, e o grupo sobrevive a
 * ele; no Windows os órfãos perdem o vínculo com a árvore e o `taskkill /T` não os alcança mais.
 */
export function killLeftovers(pid: number | undefined): void {
  if (pid === undefined || process.platform === "win32") return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // nenhum processo sobrou no grupo (o normal)
  }
}

export class ClaudeCliRunner implements AgentRunner {
  constructor(private readonly opts: ClaudeCliRunnerOptions = {}) {}

  run(req: AgentRunRequest): Promise<AgentRunResult> {
    if (req.tools?.length) {
      return Promise.reject(new Error("o Claude Code em modo headless não oferece chamadas entre agentes; use o Agent SDK para este nó"));
    }
    let prepared: ReturnType<typeof prepareClaudeArgs>;
    try {
      prepared = prepareClaudeArgs(req, this.opts.defaultModel);
    } catch (err) {
      return Promise.reject(err);
    }
    const { args, cleanup } = prepared;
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
      let overflow = false;
      let tail = ""; // últimas linhas não reconhecidas, para mensagem de erro
      let result: ClaudeJsonResult | undefined;

      const draft = req.onDraft ? draftStream() : undefined;
      const handleLine = (line: string) => {
        if (!line.trim()) return;
        if (draft && line.includes('"stream_event"')) {
          try {
            const d = draft(JSON.parse(line));
            if (d) req.onDraft?.(d);
          } catch {
            /* linha quebrada: o passo completo chega depois */
          }
          return;
        }
        const parsed = parseStreamLine(line);
        for (const p of parsed.progress) req.onProgress?.(p);
        if (parsed.result) result = parsed.result;
        else if (!parsed.progress.length) tail = line.slice(0, 500);
      };

      // Decodifica no fluxo: um caractere acentuado dividido entre dois pedaços não vira lixo.
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (d: string) => {
        if (overflow) return;
        buffer += d;
        let nl: number;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          handleLine(buffer.slice(0, nl));
          buffer = buffer.slice(nl + 1);
        }
        if (buffer.length > MAX_STREAM_LINE) {
          overflow = true;
          buffer = "";
          killTree(child);
        }
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (d: string) => (stderr = (stderr + d).slice(-MAX_STDERR)));
      child.on("error", reject);
      child.on("close", (code) => {
        req.signal?.removeEventListener("abort", onAbort);
        killLeftovers(child.pid);
        if (aborted) return reject(new Error("execução cancelada"));
        if (overflow) return reject(new Error(`o claude mandou uma linha de saída com mais de ${MAX_STREAM_LINE / 1024 / 1024} MB sem quebra; a etapa foi interrompida`));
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
