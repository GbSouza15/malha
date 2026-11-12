import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { git } from "./git.js";

// Procura senhas e chaves escritas no código, sem precisar de conta nem de ferramenta instalada.
// Nunca devolve o segredo em si: só arquivo, linha, tipo e um trecho mascarado.

const RULES: Array<{ name: string; re: RegExp }> = [
  { name: "chave privada", re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP |ENCRYPTED )?PRIVATE KEY-----/ },
  { name: "chave da AWS", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: "token do GitHub", re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{40,}\b/ },
  { name: "chave da Anthropic", re: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: "chave da OpenAI", re: /\bsk-(?:proj-)?[A-Za-z0-9]{32,}\b/ },
  { name: "token do Slack", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ },
  { name: "chave do Stripe", re: /\b[rs]k_live_[A-Za-z0-9]{20,}\b/ },
  { name: "chave do Google", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  {
    name: "senha ou chave no código",
    re: /\b(?:password|passwd|senha|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)\b["']?\s*[:=]\s*["']([^"'\s]{8,})["']/i,
  },
];

/** Valores que são claramente exemplo ou leitura de variável, não um segredo de verdade. */
const PLACEHOLDER = /^(?:x+|\*+|\.+|changeme|change_me|example|exemplo|your[_-]|seu[_-]|sua[_-]|<.*>|\$\{|process\.env|os\.environ|test|dummy|fake|placeholder|password|senha|secret)/i;

const MAX_FILE_BYTES = 1024 * 1024;
const SKIP_DIRS = new Set([".git", "node_modules", ".venv", "venv", "dist", "build", "out", "target", "coverage", ".next"]);
/** Arquivos que costumam ter hashes longos que parecem chaves. */
const SKIP_FILES = /(?:^|[\\/])(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|go\.sum)$|\.(?:min\.js|map|png|jpe?g|gif|webp|ico|pdf|zip|gz|woff2?|ttf|exe|dll|so|dylib)$/i;

export interface SecretFinding {
  file: string;
  line: number;
  kind: string;
  /** Início do valor e o resto mascarado: "sk-a…(38)". */
  preview: string;
}

const mask = (s: string) => `${s.slice(0, 4)}…(${s.length})`;

/** Arquivos do projeto: os do git (rastreados e novos, sem os ignorados); fora de um repositório, varre a pasta. */
export async function projectFiles(cwd: string): Promise<string[]> {
  const r = await git(cwd, ["ls-files", "-co", "--exclude-standard", "-z"]).catch(() => null);
  if (r && r.code === 0) return r.stdout.split("\0").filter(Boolean);
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 8 || out.length > 20000) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(join(dir, e.name), depth + 1);
      } else if (e.isFile()) out.push(relative(cwd, join(dir, e.name)));
    }
  };
  walk(cwd, 0);
  return out;
}

export function scanText(text: string, file: string): SecretFinding[] {
  const found: SecretFinding[] = [];
  const lines = text.split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    if (line.length > 2000) continue; // linha minificada
    for (const rule of RULES) {
      const m = rule.re.exec(line);
      if (!m) continue;
      const value = m[1] ?? m[0];
      if (m[1] !== undefined && PLACEHOLDER.test(value)) continue;
      found.push({ file, line: i + 1, kind: rule.name, preview: mask(value) });
      break; // uma regra por linha basta
    }
  }
  return found;
}

export async function scanSecrets(cwd: string): Promise<SecretFinding[]> {
  const findings: SecretFinding[] = [];
  for (const file of await projectFiles(cwd)) {
    if (SKIP_FILES.test(file)) continue;
    const full = join(cwd, file);
    let text: string;
    try {
      if (statSync(full).size > MAX_FILE_BYTES) continue;
      text = readFileSync(full, "utf8");
    } catch {
      continue;
    }
    if (text.includes("\0")) continue; // binário
    findings.push(...scanText(text, file.replaceAll("\\", "/")));
  }
  return findings;
}
