import { closeSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createSdkMcpServer, query as sdkQuery, tool, type Options, type SDKMessage, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

/** Libera todas as ferramentas de um servidor MCP. */
const mcpToolPattern = (server: string) => `mcp__${server}`;
import { claudeUsage, COMPACT_ENV, draftStream, explainCompactThrash, killTree, progressFromBlocks, progressFromSystem } from "@malha/engine";
import type { AgentQuestion, AgentRunRequest, AgentRunResult, AgentRunner, AgentTool, AgentToolParam, AgentToolResult, FollowUps } from "@malha/engine/types";

// Runner da API key: executa os agentes com o Claude Agent SDK usando a chave da própria pessoa (BYOK).
// Diferente do `runner-claude-cli` (que usa o `claude` instalado, com o login de quem usa), este nunca toca no login de ninguém: o ambiente do subprocesso é montado do zero e a
// execução é abortada se a autenticação não vier da chave informada.

export interface AgentSdkRunnerOptions {
  /** Lê a API key do cliente no momento da execução (o app a guarda cifrada e nunca a repassa à interface). */
  apiKey?: () => string | undefined;
  /** Pasta de configuração própria do Claude Code, vazia e isolada: sem login, settings ou CLAUDE.md do usuário. */
  configDir?: string;
  /**
   * USO PESSOAL apenas: autentica com o login do `claude` deste computador (sem API key), como o
   * `runner-claude-cli`. Serve para o build pessoal ter o que só o SDK oferece (perguntar permissões).
   * Nunca no produto: aí vale o BYOK estrito.
   */
  localLogin?: boolean;
  /** Modelo usado quando o nó não define um. */
  defaultModel?: string;
  /** Só se o binário embutido do SDK não estiver disponível na plataforma. */
  pathToClaudeCodeExecutable?: string;
  /** Ambiente de onde herdar o que for neutro (PATH, HOME…). Padrão: process.env. */
  baseEnv?: NodeJS.ProcessEnv;
  /** Endereço da API, para proxy/gateway corporativo (e testes). Definido por quem configura o app, nunca herdado do ambiente. */
  baseUrl?: string;
  /**
   * Outro provedor compatível com a API da Anthropic (OpenRouter, DeepSeek, Ollama…), no `baseUrl`. A chave vai como
   * token (Authorization: Bearer) e todo modelo do Claude Code (os apelidos e o rápido de fundo) vira `model`.
   */
  gateway?: { model: string };
  /** Para testes: substitui o `query` do SDK. */
  queryFn?: typeof sdkQuery;
}

/**
 * Ambiente do subprocesso, montado do zero: herda só o neutro, descarta TUDO que for `ANTHROPIC_*`,
 * `CLAUDE*` ou `CLAUDECODE` (que poderia redirecionar a autenticação ou o destino das chamadas, como as
 * variáveis que o app desktop do Claude injeta) e fixa a chave e a pasta de configuração isolada.
 */
export function buildSdkEnv(baseEnv: NodeJS.ProcessEnv, apiKey: string, configDir: string, baseUrl?: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v === undefined || /^(ANTHROPIC_|CLAUDE|CLAUDECODE)/i.test(k)) continue;
    env[k] = v;
  }
  env["ANTHROPIC_API_KEY"] = apiKey;
  if (baseUrl) env["ANTHROPIC_BASE_URL"] = baseUrl; // só quando o dono do app define (ex.: proxy corporativo); nunca herdado
  env["CLAUDE_CONFIG_DIR"] = configDir;
  env["CLAUDE_AGENT_SDK_CLIENT_APP"] = "malha";
  Object.assign(env, COMPACT_ENV);
  return env;
}

/**
 * Ambiente para outro provedor: o mesmo isolamento do BYOK, com a chave como token, a chave da Anthropic vazia (senão
 * o Claude Code a preferiria) e todos os modelos apontando para o escolhido, inclusive o "rápido" que ele usa por baixo.
 */
export function buildGatewayEnv(baseEnv: NodeJS.ProcessEnv, token: string, configDir: string, baseUrl: string, model: string): Record<string, string> {
  const env = buildSdkEnv(baseEnv, "", configDir, baseUrl);
  env["ANTHROPIC_API_KEY"] = "";
  env["ANTHROPIC_AUTH_TOKEN"] = token;
  for (const k of ["ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_SMALL_FAST_MODEL", "CLAUDE_CODE_SUBAGENT_MODEL"]) env[k] = model;
  // Sem telemetria nem chamadas extras para a Anthropic: o provedor é outro.
  env["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"] = "1";
  return env;
}

/** Com outro provedor, modelo do Claude (apelido ou nome) vira o modelo escolhido; outro nome fica como está. */
export function gatewayModel(nodeModel: string | undefined, model: string): string {
  return nodeModel && !/^(claude|opus|sonnet|haiku|default|best|opusplan)\b/i.test(nodeModel) ? nodeModel : model;
}

/** Ambiente para o modo `localLogin`: o do usuário, menos a marca de "já dentro do Claude Code" (que bloqueia sessões aninhadas). */
export function buildLocalLoginEnv(baseEnv: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(baseEnv)) if (v !== undefined && k !== "CLAUDECODE") env[k] = v;
  env["CLAUDE_AGENT_SDK_CLIENT_APP"] = "malha";
  // O login pessoal traria os conectores da conta claude.ai (e-mail, documentos…): o agente só tem as ferramentas do nó.
  env["ENABLE_CLAUDEAI_MCP_SERVERS"] = "false";
  Object.assign(env, COMPACT_ENV);
  return env;
}

/** O alvo do pedido, para a pessoa decidir: o comando, o arquivo ou o link (sem o nome da ferramenta). */
export function describeToolUse(input: Record<string, unknown>): string {
  for (const key of ["command", "file_path", "url", "query", "pattern", "path", "notebook_path"]) {
    const v = input[key];
    if (typeof v === "string" && v.trim()) return v.length > 500 ? `${v.slice(0, 500)}…` : v;
  }
  const raw = JSON.stringify(input);
  return raw.length > 300 ? `${raw.slice(0, 300)}…` : raw;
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
 * As instruções do repositório (CLAUDE.md e .claude/CLAUDE.md da pasta da etapa). O SDK roda sem nenhuma fonte
 * de configuração (o `.claude/settings.json` de um repositório traria hooks que rodam comandos sem perguntar,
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

/** "Bash(node *)" -> "Bash": a lista `tools` do SDK pede nomes; os padrões ficam em `allowedTools`. */
const toolName = (entry: string) => entry.replace(/\(.*$/s, "").trim();

const PERMISSION_MODE = {
  plan: "plan",
  acceptEdits: "acceptEdits",
  dontAsk: "dontAsk",
  // "manual": o que não está liberado vai para `canUseTool` (pergunta à pessoa); sem quem responda, é negado.
  manual: "default",
  // "auto" é nosso (libera tudo pelo `canUseTool`), não o modo classificador do Claude Code.
  auto: "default",
} as const;

/** As perguntas da ferramenta AskUserQuestion, conferidas e com tamanho limitado (o texto vem do modelo). */
export function readQuestions(input: Record<string, unknown>): AgentQuestion[] {
  const cut = (v: unknown, n: number) => (typeof v === "string" ? v.trim().slice(0, n) : "");
  const list = Array.isArray(input.questions) ? input.questions.slice(0, 4) : [];
  const out: AgentQuestion[] = [];
  for (const q of list) {
    if (!q || typeof q !== "object") continue;
    const o = q as Record<string, unknown>;
    const question = cut(o.question, 400);
    const options = (Array.isArray(o.options) ? o.options : [])
      .slice(0, 4)
      .map((x) => (x && typeof x === "object" ? (x as Record<string, unknown>) : {}))
      .map((x) => ({ label: cut(x.label, 80), ...(cut(x.description, 300) ? { description: cut(x.description, 300) } : {}) }))
      .filter((x) => x.label);
    if (!question || options.length < 2) continue;
    out.push({ question, ...(cut(o.header, 24) ? { header: cut(o.header, 24) } : {}), options, multiSelect: o.multiSelect === true });
  }
  return out;
}

/** Comandos que mandam algo para fora: no Automático, continuam perguntando. */
const OUTWARD = /\bgit\s+push\b|\bgh\s+pr\s+(create|merge|close|edit|comment|review)\b|\bgh\s+release\b|\bnpm\s+publish\b|\bpnpm\s+publish\b|\bdotnet\s+nuget\s+push\b/i;
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/**
 * No Automático, o que ainda pergunta: push, PR e publicar (vão para fora do computador) e editar arquivo fora da pasta
 * do trabalho. O resto roda sem perguntar.
 */
export function stillAsks(name: string, input: Record<string, unknown>, cwd: string): boolean {
  if (name === "Bash") return typeof input["command"] === "string" && OUTWARD.test(input["command"]);
  if (EDIT_TOOLS.has(name)) {
    const file = input["file_path"] ?? input["notebook_path"];
    if (typeof file !== "string" || !file) return false;
    const rel = relative(resolve(cwd), resolve(cwd, file));
    return rel === ".." || rel.startsWith(`..${sep}`) || rel.startsWith("../") || isAbsolute(rel);
  }
  return false;
}

/** Nome do servidor MCP em processo que leva as ferramentas de chamada ("pode chamar"). */
export const CALLS_SERVER = "malha";

const PEDIDO = { pedido: z.string().describe("O que você precisa, com todo o contexto necessário.") };

/** Os campos de uma ferramenta no formato que o SDK pede (um objeto de esquemas zod). */
export function paramsShape(params: AgentToolParam[]): Record<string, z.ZodType> {
  const base = (p: AgentToolParam) => (p.type === "number" ? z.number() : p.type === "boolean" ? z.boolean() : z.string()).describe(p.description);
  return Object.fromEntries(params.map((p) => [p.name, p.required ? base(p) : base(p).optional()]));
}

/** O que a ferramenta devolveu, no formato do MCP: texto e, se houver, a imagem antes dele. */
export function toolContent(r: string | AgentToolResult) {
  if (typeof r === "string") return { content: [{ type: "text" as const, text: r }] };
  return {
    content: [
      ...(r.image ? [{ type: "image" as const, data: r.image.data, mimeType: r.image.mimeType }] : []),
      { type: "text" as const, text: r.text },
    ],
  };
}

/** As ferramentas de quem trabalha no modo "perguntar" (o Dev): ler, editar, rodar comandos e consultar a web. */
export const ASK_TOOLS = ["Read", "Write", "Edit", "Glob", "Grep", "Bash", "NotebookEdit", "WebFetch", "WebSearch", "TodoWrite", "TaskStop"] as const;

/** As ferramentas de chamada viram um servidor MCP no próprio processo; o agente as vê como mcp__malha__<nome>. */
export function callsServer(tools: AgentTool[]) {
  return createSdkMcpServer({
    name: CALLS_SERVER,
    version: "1.0.0",
    alwaysLoad: true,
    tools: tools.map((t) =>
      t.params
        ? tool(t.name, t.description, paramsShape(t.params), async (args) => toolContent(await t.run(JSON.stringify(args))))
        : tool(t.name, t.description, PEDIDO, async ({ pedido }) => toolContent(await t.run(pedido))),
    ),
  });
}

export const callToolId = (t: Pick<AgentTool, "name">) => `mcp__${CALLS_SERVER}__${t.name}`;

export function buildSdkOptions(
  req: AgentRunRequest,
  o: {
    env: Record<string, string>;
    defaultModel?: string;
    pathToClaudeCodeExecutable?: string;
    abortController: AbortController;
    stderr?: (s: string) => void;
    spawnClaudeCodeProcess?: Options["spawnClaudeCodeProcess"];
    /** O CLAUDE.md da pasta da etapa (veja `readRepoInstructions`). */
    repoInstructions?: string;
  },
): Options {
  const { node } = req;
  const model = node.model ?? o.defaultModel;
  // Automático: tudo é permitido sem perguntar, menos o que sai do computador ou da pasta (push, PR, arquivo de fora),
  // que ainda vai para a pessoa quando há quem responda. Manual com quem responda: o não liberado vai para a pessoa.
  const ask = node.permissionMode === "auto" ? async () => true : node.permissionMode === "manual" ? req.askPermission : undefined;
  const autoAsk = node.permissionMode === "auto" ? req.askPermission : undefined;
  // Perguntas de múltipla escolha: só quando há quem responda (a conversa do app).
  const questions = ask ? req.askQuestions : undefined;
  // Chamar a equipe nunca precisa de permissão: a ligação "pode chamar" já é a permissão.
  const callTools = req.tools ?? [];
  // Anexos: ler é sempre liberado, senão o agente não vê o que veio com a tarefa.
  const files = req.attachments ?? [];
  const withRead = files.length && !node.allowedTools.includes("Read") ? [...node.allowedTools, "Read"] : node.allowedTools;
  // Skills ligadas: a ferramenta Skill entra junto (sem ela o agente não abre nenhuma).
  const plugins = req.plugins ?? [];
  const nodeTools = plugins.length && !withRead.includes("Skill") ? [...withRead, "Skill"] : withRead;
  const external = req.mcpServers ?? [];
  const allowed = [...nodeTools, ...callTools.map(callToolId), ...external.map((s) => mcpToolPattern(s.name))];
  const servers: NonNullable<Options["mcpServers"]> = {
    ...Object.fromEntries(
      external.map((s) => [s.name, s.transport === "stdio" ? { type: "stdio" as const, command: s.command, args: s.args, env: s.env } : { type: "http" as const, url: s.url, headers: s.headers }]),
    ),
    ...(callTools.length ? { [CALLS_SERVER]: callsServer(callTools) } : {}),
  };
  const role = `Seu papel: ${node.role}.
${node.systemPrompt}${o.repoInstructions ? `\n\nInstruções do repositório (CLAUDE.md):\n${o.repoInstructions}` : ""}`;
  // Sem ferramenta nenhuma (nem perguntar, nem chamar ninguém), a etapa só escreve: basta um prompt mínimo.
  // Com ferramentas, o prompt do Claude Code sem as partes desta máquina (pasta, git), para o cache valer entre worktrees.
  const textOnly = !ask && nodeTools.length === 0 && callTools.length === 0 && external.length === 0;
  const options: Options = {
    cwd: req.cwd,
    ...(model ? { model } : {}),
    ...(node.effort ? { effort: node.effort } : {}),
    systemPrompt: textOnly ? role : { type: "preset", preset: "claude_code", append: role, excludeDynamicSections: true },
    // Política de segurança: sem ferramentas declaradas, o agente não tem NENHUMA (nunca "todas").
    // Exceções: no "automático" (escolha explícita de quem configurou), todas. No "perguntar", as de trabalho de um
    // dev existem, mas o que não está liberado só roda se a pessoa permitir; não o conjunto inteiro do Claude Code:
    // a descrição de cada ferramenta vai em toda chamada, e subagentes (Agent), Monitor e modo de plano gastam
    // tokens sem servir ao time (quem divide o trabalho é o time).
    tools:
      node.permissionMode === "auto"
        ? { type: "preset", preset: "claude_code" }
        : ask
          ? [...new Set([...ASK_TOOLS, ...(questions ? ["AskUserQuestion"] : []), ...nodeTools.map(toolName)])]
          : [...new Set(nodeTools.map(toolName))],
    ...(files.length ? { additionalDirectories: [...new Set(files.map((a) => dirname(a.path)))] } : {}),
    allowedTools: allowed,
    // Só as pastas que o app montou; nenhum servidor MCP vindo delas (as ferramentas externas são as do agente).
    ...(plugins.length
      ? {
          plugins: plugins.map((path) => ({ type: "local" as const, path, skipMcpDiscovery: true })),
          // Só as skills ligadas aparecem (as que vêm junto com o Claude Code ficam de fora). Pasta = nome da skill.
          skills: plugins.map((path) => `malha-${basename(path)}:${basename(path)}`),
        }
      : {}),
    ...(Object.keys(servers).length ? { mcpServers: servers } : {}),
    permissionMode: PERMISSION_MODE[node.permissionMode],
    ...(ask
      ? {
          // As perguntas de múltipla escolha vão para a conversa do app (quando há quem responda); senão, nenhuma.
          ...(questions ? {} : { disallowedTools: ["AskUserQuestion"] }),
          canUseTool: async (name: string, input: Record<string, unknown>, { signal }: { signal: AbortSignal }) => {
            if (signal.aborted) return { behavior: "deny" as const, message: "execução cancelada", interrupt: true };
            if (name === "AskUserQuestion") {
              const qs = readQuestions(input);
              if (!questions || !qs.length) return { behavior: "deny" as const, message: "Não há como perguntar agora: siga com a opção mais segura e diga na resposta qual escolheu." };
              const answers = await questions(qs);
              return answers
                ? { behavior: "allow" as const, updatedInput: { ...input, answers } }
                : { behavior: "deny" as const, message: "A pessoa pulou a pergunta. Siga com a opção mais segura e diga na resposta qual escolheu e por quê." };
            }
            if (callTools.some((t) => callToolId(t) === name)) return { behavior: "allow" as const, updatedInput: input };
            // Ferramenta externa ligada ao agente: ligar já é liberar
            if (external.some((s) => name.startsWith(`${mcpToolPattern(s.name)}__`))) return { behavior: "allow" as const, updatedInput: input };
            if (node.permissionMode === "auto" && (!autoAsk || !stillAsks(name, input, req.cwd))) return { behavior: "allow" as const, updatedInput: input };
            const ok = await (autoAsk ?? ask)({ tool: name, detail: describeToolUse(input) });
            return ok
              ? { behavior: "allow" as const, updatedInput: input }
              : { behavior: "deny" as const, message: "A pessoa que acompanha a execução negou isto. Siga sem, ou explique no resultado o que ficou faltando." };
          },
        }
      : {}),
    env: o.env,
    // Nenhuma fonte de configuração: nem a pessoal, nem a do repositório (hooks de um .claude/settings.json rodariam
    // comandos sem perguntar e `permissions.allow` liberaria ferramentas além das do nó). O CLAUDE.md vai no prompt.
    settingSources: [],
    // Só os servidores MCP que o próprio Malha passa (as chamadas da equipe); nenhum do usuário ou do projeto.
    strictMcpConfig: true,
    // Memória (modo conversa): grava a sessão e continua a anterior, se houver.
    persistSession: req.session !== undefined,
    ...(req.session?.resume ? { resume: req.session.resume } : {}),
    abortController: o.abortController,
    ...(node.maxTurns ? { maxTurns: node.maxTurns } : {}),
    ...(node.outputSchema ? { outputFormat: { type: "json_schema" as const, schema: node.outputSchema } } : {}),
    // Quem mostra a resposta aparecendo recebe também os pedaços do modelo enquanto ele escreve.
    ...(req.onDraft ? { includePartialMessages: true } : {}),
    ...(req.budgetRemainingUsd !== undefined && req.budgetRemainingUsd > 0 ? { maxBudgetUsd: req.budgetRemainingUsd } : {}),
    ...(o.pathToClaudeCodeExecutable ? { pathToClaudeCodeExecutable: o.pathToClaudeCodeExecutable } : {}),
    ...(o.stderr ? { stderr: o.stderr } : {}),
    ...(o.spawnClaudeCodeProcess ? { spawnClaudeCodeProcess: o.spawnClaudeCodeProcess } : {}),
  };
  return options;
}

/** Explica em português um erro de autenticação/cobrança/limite devolvido pela API. */
/** Com `localLogin` (assinatura), a falha de autenticação é o login do Claude Code, não uma chave. */
export function explainApiError(code: string, detail?: string, opts: { localLogin?: boolean } = {}): string {
  const thrash = detail ? explainCompactThrash(detail) : null;
  if (thrash) return thrash;
  const base: Record<string, string> = {
    authentication_failed: "A Anthropic recusou a API key (inválida, revogada ou de outra organização). Confira a chave nas configurações.",
    oauth_org_not_allowed: "A organização não tem permissão para usar este acesso.",
    account_on_hold: "A conta da Anthropic está suspensa.",
    verification_required: "A conta da Anthropic precisa de verificação antes de continuar.",
    billing_error: "Problema de cobrança na conta da Anthropic (crédito esgotado ou forma de pagamento inválida).",
    rate_limit: "Limite de uso da API atingido. Tente de novo em instantes ou aumente o limite da sua conta.",
    overloaded: "A API da Anthropic está sobrecarregada. Tente novamente em instantes.",
    invalid_request: "A API recusou a requisição (parâmetros inválidos).",
    model_not_found: "O modelo pedido não existe ou a sua chave não tem acesso a ele.",
    server_error: "Erro no servidor da Anthropic. Tente novamente.",
    max_output_tokens: "A resposta do agente passou do limite de tokens de saída.",
    cloud_credential_error: "Falha nas credenciais de nuvem usadas pelo provedor.",
  };
  if (opts.localLogin && code === "authentication_failed") {
    base[code] = "O login do Claude Code expirou ou não foi feito. Entre de novo (no Malha, em \"Entrar no Claude de novo\", ou no terminal: claude auth login).";
  }
  const msg = base[code] ?? `Erro da API (${code}).`;
  return detail && !msg.includes(detail) ? `${msg} [${detail}]` : msg;
}

export interface ClaudeLimitWindow {
  /** 300 = 5 horas, 10080 = semana. */
  minutes: number;
  /** Só quando a janela é de um modelo (ex.: "Opus"). */
  model?: string;
  usedPercent: number;
  /** ISO 8601. */
  resetsAt: string | null;
}

export interface ClaudePlanUsage {
  /** "max", "pro"…; null com API key. */
  plan: string | null;
  /** false: os limites de plano não se aplicam (API key, Bedrock…) ou não vieram. */
  available: boolean;
  windows: ClaudeLimitWindow[];
}

type RawWindow = { utilization?: number | null; resets_at?: string | null } | null | undefined;

/** O formato do `/usage` (a API do SDK é experimental: tudo aqui é tolerante a campos que faltam). */
export function toClaudePlanUsage(raw: { subscription_type?: string | null; rate_limits_available?: boolean; rate_limits?: Record<string, unknown> | null }): ClaudePlanUsage {
  const r = raw.rate_limits ?? {};
  const windows: ClaudeLimitWindow[] = [];
  const add = (key: string, minutes: number, model?: string) => {
    const w = r[key] as RawWindow;
    if (w && typeof w.utilization === "number") windows.push({ minutes, ...(model ? { model } : {}), usedPercent: w.utilization, resetsAt: w.resets_at ?? null });
  };
  add("five_hour", 300);
  add("seven_day", 10080);
  add("seven_day_opus", 10080, "Opus");
  add("seven_day_sonnet", 10080, "Sonnet");
  return { plan: raw.subscription_type ?? null, available: raw.rate_limits_available === true && windows.length > 0, windows };
}

/**
 * Lê os limites do plano da assinatura de quem está logado no `claude`, sem gastar nada: abre uma sessão sem
 * mensagem e pede os dados do `/usage`. A API é experimental; se ela mudar, a tela mostra "indisponível".
 */
export async function readClaudePlanUsage(o: { executable?: string; baseEnv?: NodeJS.ProcessEnv; queryFn?: typeof sdkQuery; timeoutMs?: number } = {}): Promise<ClaudePlanUsage> {
  async function* never(): AsyncGenerator<never> {
    await new Promise(() => undefined);
  }
  const q = (o.queryFn ?? sdkQuery)({
    prompt: never(),
    options: {
      env: buildLocalLoginEnv(o.baseEnv ?? process.env),
      settingSources: [],
      strictMcpConfig: true,
      persistSession: false,
      ...(o.executable ? { pathToClaudeCodeExecutable: o.executable } : {}),
    },
  });
  const usage = (q as unknown as { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?: (opts: { skipBehaviors: boolean }) => Promise<Parameters<typeof toClaudePlanUsage>[0]> })
    .usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
  try {
    if (!usage) throw new Error("esta versão do SDK não informa o uso");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const raw = await Promise.race([
      usage.call(q, { skipBehaviors: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("o Claude Code não respondeu a tempo")), o.timeoutMs ?? 30_000);
      }),
    ]).finally(() => clearTimeout(timer));
    return toClaudePlanUsage(raw);
  } finally {
    q.close?.();
  }
}

type ResultMessage = Extract<SDKMessage, { type: "result" }>;

/** O texto que leva as mensagens da pessoa ao agente, no meio do trabalho. */
export const followUpText = (notes: string[]) =>
  `Mensagem da pessoa enquanto você trabalhava (leve em conta a partir de agora):\n${notes.map((n) => `- ${n}`).join("\n")}`;

/**
 * Resultado de um turno que o próprio Claude Code criou, e não do pedido: ao continuar uma sessão, ele avisa das tarefas
 * em segundo plano que pararam quando a anterior terminou, num turno à parte. Esse turno fecha com um resultado vazio,
 * sem eco do que mandamos e sem resposta do modelo; tratá-lo como a resposta encerrava o pedido no meio do trabalho.
 * `sent` são os ids do que mandamos (no modo streaming), para reconhecer um resultado que é de outro envio.
 */
export function isSystemTurnResult(r: ResultMessage, sent?: ReadonlySet<string>): boolean {
  if (r.is_error || r.subtype !== "success") return false;
  const echo = r as { user_message_uuids?: string[]; user_message_uuid?: string };
  const ids = echo.user_message_uuids ?? (echo.user_message_uuid ? [echo.user_message_uuid] : undefined);
  if (ids?.length) return sent ? !ids.some((id) => sent.has(id)) : false;
  return !(r.result ?? "").trim() && (r.usage?.output_tokens ?? 0) === 0;
}

/**
 * A entrada da sessão em modo streaming: o pedido e, depois, cada mensagem nova da pessoa. O Claude Code encaixa a
 * mensagem no trabalho em andamento (entre um passo e outro) ou faz dela um turno seguinte, na mesma sessão.
 * `answered` diz, a cada resultado, se tudo o que foi mandado já foi respondido (então o trabalho acabou).
 */
export function openFollowUps(prompt: string, followUps: FollowUps) {
  const sent = new Set<string>();
  const consumed = new Set<string>();
  let stopped = false;
  // Chegou mensagem desde a última vez que a entrada olhou (ainda pode não ter sido mandada).
  let arrived = false;
  let wake: (() => void) | undefined;
  const off = followUps.onArrive(() => {
    arrived = true;
    wake?.();
  });
  const message = (text: string): SDKUserMessage => {
    const uuid = randomUUID();
    sent.add(uuid);
    return { type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, uuid };
  };
  async function* input(): AsyncGenerator<SDKUserMessage> {
    yield message(prompt);
    while (!stopped) {
      arrived = false;
      const notes = followUps.take();
      if (notes.length) {
        yield message(followUpText(notes));
        continue;
      }
      if (!arrived && !stopped) await new Promise<void>((resolve) => (wake = resolve));
      wake = undefined;
    }
  }
  return {
    input: input(),
    sent: sent as ReadonlySet<string>,
    answered(result: ResultMessage): boolean {
      const ids = (result as { user_message_uuids?: string[] }).user_message_uuids;
      if (ids) for (const id of ids) consumed.add(id);
      // Claude Code mais antigo, sem a lista: confia na contagem do que ainda está na fila.
      else if (!result.queued_turn_count) for (const id of sent) consumed.add(id);
      return !arrived && [...sent].every((id) => consumed.has(id));
    },
    stop() {
      stopped = true;
      off();
      wake?.();
    },
  };
}

export class AgentSdkRunner implements AgentRunner {
  constructor(private readonly opts: AgentSdkRunnerOptions) {}

  async run(req: AgentRunRequest): Promise<AgentRunResult> {
    const local = this.opts.localLogin === true;
    const apiKey = local ? undefined : this.opts.apiKey?.()?.trim();
    const gw = local ? undefined : this.opts.gateway;
    if (!local && !apiKey) throw new Error(gw ? "Nenhuma chave do provedor configurada. Informe a chave nas configurações do app." : "Nenhuma API key da Anthropic configurada. Informe a sua chave nas configurações do app.");
    if (!local && !this.opts.configDir) throw new Error("configDir é obrigatório no modo API key");
    if (gw && !this.opts.baseUrl) throw new Error("o provedor precisa de um endereço");
    if (gw) req = { ...req, node: { ...req.node, model: gatewayModel(req.node.model, gw.model) } };

    const abort = new AbortController();
    const onAbort = () => abort.abort();
    if (req.signal?.aborted) abort.abort();
    else req.signal?.addEventListener("abort", onAbort, { once: true });

    // Só o fim do stderr interessa (vai na mensagem de erro): não acumula sem limite numa etapa longa.
    const stderr: string[] = [];
    const noteStderr = (s: string) => {
      stderr.push(s.slice(0, 500));
      if (stderr.length > 100) stderr.shift();
    };
    const env = local
      ? buildLocalLoginEnv(this.opts.baseEnv ?? process.env)
      : gw
        ? buildGatewayEnv(this.opts.baseEnv ?? process.env, apiKey!, this.opts.configDir!, this.opts.baseUrl!, gw.model)
        : buildSdkEnv(this.opts.baseEnv ?? process.env, apiKey!, this.opts.configDir!, this.opts.baseUrl);

    // Criamos nós mesmos o processo do Claude Code para poder encerrar a ÁRVORE dele. Só abortar o SDK
    // mata o `claude`, mas deixa vivos os processos que as ferramentas lançaram (um `npm test`, um
    // servidor…), que seguem prendendo os arquivos da pasta de trabalho.
    let child: ChildProcess | undefined;
    const killChild = () => {
      if (child && child.exitCode === null && !child.killed) killTree(child);
    };
    const spawnClaudeCodeProcess: Options["spawnClaudeCodeProcess"] = (so) => {
      child = spawn(so.command, so.args, {
        cwd: so.cwd,
        env: so.env as NodeJS.ProcessEnv,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        detached: process.platform !== "win32", // líder de grupo: o kill alcança os filhos
      });
      child.stderr?.on("data", (d: Buffer) => noteStderr(d.toString("utf8")));
      return child as never;
    };
    const killOnAbort = () => killChild();
    req.signal?.addEventListener("abort", killOnAbort, { once: true });

    // Conversa com o líder: a sessão fica aberta para as mensagens que a pessoa mandar enquanto ele trabalha.
    const live = req.followUps && !req.node.outputSchema ? openFollowUps(req.prompt, req.followUps) : undefined;

    const q = (this.opts.queryFn ?? sdkQuery)({
      prompt: live ? live.input : req.prompt,
      options: buildSdkOptions(req, {
        env,
        defaultModel: this.opts.defaultModel,
        pathToClaudeCodeExecutable: this.opts.pathToClaudeCodeExecutable,
        abortController: abort,
        stderr: noteStderr,
        repoInstructions: readRepoInstructions(req.instructionsFrom ?? req.cwd),
        // Com um `query` falso (testes) não há processo a controlar.
        ...(this.opts.queryFn ? {} : { spawnClaudeCodeProcess }),
      }),
    });

    const draft = req.onDraft ? draftStream() : undefined;
    let result: ResultMessage | undefined;
    // O resultado de um turno do próprio Claude Code: só vale se nenhum outro vier.
    let systemResult: ResultMessage | undefined;
    let apiError: string | undefined;
    try {
      for await (const m of q) {
        if (m.type === "system" && m.subtype === "init") {
          // BYOK estrito: se o SDK não está usando a chave informada, não executa (não pega carona em login nenhum).
          // Com outro provedor a chave vai como token: o SDK não a conta como "API key" (a pasta de configuração é
          // nossa e vazia, então não há outro login de onde vir).
          const sourceOk = gw ? m.apiKeySource === "none" || m.apiKeySource === "ANTHROPIC_API_KEY" : m.apiKeySource === "ANTHROPIC_API_KEY";
          if (!local && !sourceOk) {
            abort.abort();
            throw new Error(`O runner BYOK exige autenticação pela API key informada, mas a fonte detectada foi "${m.apiKeySource}". Execução abortada.`);
          }
        } else if (m.type === "system") {
          // A conversa compactada (o Claude Code resumiu o começo para caber): um passo visível.
          const compact = progressFromSystem(m);
          if (compact) req.onProgress?.(compact);
        } else if (m.type === "stream_event") {
          const d = draft?.(m);
          if (d) req.onDraft?.(d);
        } else if (m.type === "assistant") {
          if (m.error) apiError = m.error;
          for (const p of progressFromBlocks(m.message.content)) req.onProgress?.(p);
        } else if (m.type === "result") {
          if (isSystemTurnResult(m, live?.sent)) {
            systemResult = m;
            continue;
          }
          result = m;
          // Sem mensagem nova da pessoa esperando resposta: o trabalho terminou.
          if (!live || m.is_error || m.subtype !== "success" || live.answered(m)) break;
        }
      }
    } catch (err) {
      if (req.signal?.aborted) throw new Error("execução cancelada");
      if (apiError) throw new Error(explainApiError(apiError, undefined, { localLogin: this.opts.localLogin === true }));
      const extra = stderr.length ? ` (${stderr.at(-1)})` : "";
      throw err instanceof Error && err.message.startsWith("O runner BYOK") ? err : new Error(`${err instanceof Error ? err.message : String(err)}${extra}`);
    } finally {
      req.signal?.removeEventListener("abort", onAbort);
      req.signal?.removeEventListener("abort", killOnAbort);
      live?.stop();
      q.close?.();
      // Ao terminar (bem ou mal), nada que o agente lançou pode ficar vivo segurando a pasta.
      killChild();
    }

    if (req.signal?.aborted) throw new Error("execução cancelada");
    result ??= systemResult;
    if (!result) throw new Error(`O SDK terminou sem devolver um resultado.${stderr.length ? ` (${stderr.at(-1)})` : ""}`);

    if (result.is_error || result.subtype !== "success") {
      if (apiError) throw new Error(explainApiError(apiError, "result" in result ? result.result : undefined, { localLogin: this.opts.localLogin === true }));
      const why = result.subtype === "success" ? result.result : (result.errors ?? []).join("; ") || result.subtype;
      throw new Error(`o agente terminou com ${result.subtype}: ${why}`);
    }

    let output: unknown;
    if (req.node.outputSchema) {
      if (result.structured_output === undefined || result.structured_output === null) {
        throw new Error("o nó exige saída estruturada, mas o agente não devolveu `structured_output`");
      }
      output = result.structured_output;
    } else {
      output = { text: result.result };
    }
    const usage = claudeUsage(result.usage, result.modelUsage);
    return { output, text: result.result, costUsd: result.total_cost_usd ?? 0, ...(usage ? { usage } : {}), turns: result.num_turns, ...(result.session_id ? { sessionId: result.session_id } : {}) };
  }
}
