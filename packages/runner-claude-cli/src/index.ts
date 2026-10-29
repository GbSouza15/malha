import { spawn } from "node:child_process";
import type { AgentRunRequest, AgentRunResult, AgentRunner } from "@malha/engine";

// Runner que dispara o Claude Code em modo headless (`claude -p`), usando o login
// que já existe na máquina. Uso PESSOAL/dev: o produto vendido precisa de API key
// do cliente (runner agent-sdk), não da assinatura.

export interface ClaudeCliRunnerOptions {
  /** Caminho/nome do executável. Padrão: "claude" (um .exe nativo no Windows). */
  executable?: string;
  /** Modelo usado quando o nó não define um. */
  defaultModel?: string;
}

/**
 * Traduz um nó agente em argumentos do CLI. O prompt NÃO entra aqui: vai por stdin
 * (evita problemas de quoting e o limite de tamanho da linha de comando no Windows).
 *
 * Política de segurança: `allowedTools` vazio significa SEM ferramentas
 * (`--tools ""`), nunca "todas". Cada nó precisa listar o que pode usar.
 * `maxTurns` do nó ainda não é aplicado: o CLI não expõe essa flag.
 */
export function buildClaudeArgs(req: AgentRunRequest, defaultModel?: string): string[] {
  const { node } = req;
  const args = ["-p", "--output-format", "json", "--no-session-persistence"];

  const model = node.model ?? defaultModel;
  if (model) args.push("--model", model);

  args.push("--append-system-prompt", `Seu papel: ${node.role}.\n${node.systemPrompt}`);
  args.push("--permission-mode", node.permissionMode);

  if (node.allowedTools.length === 0) args.push("--tools", "");
  else args.push("--allowed-tools", ...node.allowedTools);

  if (node.outputSchema) args.push("--json-schema", JSON.stringify(node.outputSchema));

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
}

/** Interpreta o JSON final do `claude -p --output-format json`. */
export function parseClaudeResult(res: ClaudeJsonResult, expectsStructured: boolean): AgentRunResult {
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
  return { output, text, costUsd: res.total_cost_usd ?? 0, turns: res.num_turns };
}

export class ClaudeCliRunner implements AgentRunner {
  constructor(private readonly opts: ClaudeCliRunnerOptions = {}) {}

  run(req: AgentRunRequest): Promise<AgentRunResult> {
    const args = buildClaudeArgs(req, this.opts.defaultModel);
    return new Promise((resolve, reject) => {
      const child = spawn(this.opts.executable ?? "claude", args, {
        cwd: req.cwd,
        stdio: ["pipe", "pipe", "pipe"],
        signal: req.signal,
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d: Buffer) => (stdout += d));
      child.stderr.on("data", (d: Buffer) => (stderr += d));
      child.on("error", reject);
      child.on("close", (code) => {
        // Mesmo com exit != 0 o claude costuma imprimir um JSON com a causa (ex.: orçamento estourado).
        let json: ClaudeJsonResult | undefined;
        try {
          json = JSON.parse(stdout) as ClaudeJsonResult;
        } catch {
          /* tratado abaixo */
        }
        if (!json) {
          return reject(new Error(`claude saiu com código ${code} sem JSON válido.\n${stderr || stdout}`.trim()));
        }
        try {
          resolve(parseClaudeResult(json, req.node.outputSchema !== undefined));
        } catch (e) {
          reject(e);
        }
      });
      child.stdin.on("error", () => {
        /* o processo pode morrer antes de ler o prompt; o erro real vem no "close" */
      });
      child.stdin.end(req.prompt);
    });
  }
}
