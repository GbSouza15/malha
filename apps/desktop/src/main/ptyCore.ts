import { existsSync } from "node:fs";
import { join } from "node:path";
import type { CliAgentId } from "../shared/api";

// O que dá para testar sem o node-pty: quais agentes de linha de comando existem, como abrir cada um, o histórico
// de saída de cada terminal e quando um agente está trabalhando ou parado (esperando você).

export interface CliAgentDef {
  id: CliAgentId;
  name: string;
  bin: string;
}

/** Os agentes de linha de comando que o Malha sabe abrir, cada um no seu terminal (e, se quiser, na sua cópia). */
export const CLI_AGENTS: readonly CliAgentDef[] = [
  { id: "claude", name: "Claude Code", bin: "claude" },
  { id: "codex", name: "Codex", bin: "codex" },
  { id: "gemini", name: "Gemini CLI", bin: "gemini" },
  { id: "aider", name: "Aider", bin: "aider" },
];

export const agentDef = (id: unknown): CliAgentDef | undefined => CLI_AGENTS.find((a) => a.id === id);

/** O PowerShell do Windows (o pwsh, se instalado, é preferido). */
export function shellPath(find: (bin: string) => string | null, env: NodeJS.ProcessEnv = process.env): string {
  const pwsh = find("pwsh");
  if (pwsh) return pwsh;
  const sys = join(env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return existsSync(sys) ? sys : "powershell.exe";
}

/** Abre o shell; com um agente, o shell já o chama e continua aberto quando ele sai (como num terminal comum).
 *  O caminho do agente vem do PATH (achado por nós), não de texto de fora; vai entre aspas simples do PowerShell. */
export function spawnArgs(agentExe: string | null): string[] {
  const base = ["-NoLogo"];
  if (!agentExe) return base;
  return [...base, "-NoExit", "-Command", `& '${agentExe.replace(/'/g, "''")}'`];
}

/** O ambiente do terminal: o seu, sem as variáveis do Electron que mudariam como o Node e os agentes rodam. */
export function ptyEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    if (/^ELECTRON_/i.test(k) || /^NODE_OPTIONS$/i.test(k) || /^VSCODE_/i.test(k)) continue;
    out[k] = v;
  }
  out["TERM_PROGRAM"] = "Malha";
  out["COLORTERM"] = "truecolor";
  return out;
}

/** Guarda o fim da saída do terminal (para mostrar de novo ao reabrir a aba). */
export class Backlog {
  private parts: string[] = [];
  private size = 0;
  constructor(private readonly max = 256 * 1024) {}
  push(s: string): void {
    this.parts.push(s);
    this.size += s.length;
    while (this.size > this.max && this.parts.length > 1) this.size -= this.parts.shift()!.length;
    if (this.size > this.max) {
      const only = this.parts[0]!.slice(-this.max);
      this.parts = [only];
      this.size = only.length;
    }
  }
  text(): string {
    return this.parts.join("");
  }
}

/** Trabalhando: saída recente que não é só o eco do que você digitou. Parado: nada por IDLE_MS. */
export class Activity {
  busy = false;
  private lastOut = 0;
  private lastIn = 0;
  static readonly ECHO_MS = 300;
  static readonly IDLE_MS = 2500;

  input(now: number): void {
    this.lastIn = now;
  }

  /** Devolve true se passou a trabalhar agora. */
  output(now: number, bytes: number): boolean {
    if (now - this.lastIn < Activity.ECHO_MS && bytes < 512) return false; // eco do teclado
    this.lastOut = now;
    if (this.busy) return false;
    this.busy = true;
    return true;
  }

  /** Devolve true se acabou de parar. */
  tick(now: number): boolean {
    if (!this.busy || now - this.lastOut < Activity.IDLE_MS) return false;
    this.busy = false;
    return true;
  }
}
