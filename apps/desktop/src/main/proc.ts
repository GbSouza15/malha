import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ProcInfo } from "../shared/api";

// O app do projeto rodando (o "dev server") e os comandos do terminal da Conversa: processos do seu computador,
// iniciados por você, na pasta do projeto. A saída vem por linhas (sem cores) e o endereço local é achado nela.

const MAX_LINES = 1_000;
const MAX_LINE = 2_000;
const FLUSH_MS = 120;
export const MAX_PROCS_PER_PROJECT = 6;

const ANSI = /\u001b\[[0-9;?]*[A-Za-z]|\u001b\][^\u0007]*\u0007/g;
/** O primeiro endereço local que o servidor anuncia ("Local: http://localhost:5173/"). */
const LOCAL_URL = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d{2,5})?(?:\/[^\s'"<>)]*)?/i;

export function localUrlOf(line: string): string | null {
  const m = LOCAL_URL.exec(line.replace(ANSI, ""));
  return m ? m[0].replace("0.0.0.0", "localhost").replace(/[.,;]+$/, "") : null;
}

/** Um endereço que dá para abrir no navegador sem risco: só a própria máquina, http ou https. */
export function isLocalUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === "http:" || u.protocol === "https:") && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}

function readScripts(cwd: string): Record<string, unknown> | null {
  try {
    const pkg = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")) as { scripts?: unknown };
    return pkg.scripts && typeof pkg.scripts === "object" ? (pkg.scripts as Record<string, unknown>) : {};
  } catch {
    return null;
  }
}

/** Como rodar o app do projeto: o script de desenvolvimento dele. null: não achei. */
export function detectAppCommand(cwd: string): string | null {
  const scripts = readScripts(cwd);
  if (scripts) {
    const pm = existsSync(join(cwd, "pnpm-lock.yaml")) ? "pnpm" : existsSync(join(cwd, "yarn.lock")) ? "yarn" : existsSync(join(cwd, "bun.lockb")) || existsSync(join(cwd, "bun.lock")) ? "bun" : "npm";
    for (const name of ["dev", "start", "serve", "preview"]) {
      if (typeof scripts[name] === "string") return pm === "npm" && name === "start" ? "npm start" : `${pm} run ${name}`;
    }
  }
  if (existsSync(join(cwd, "manage.py"))) return "python manage.py runserver";
  if (existsSync(join(cwd, "Cargo.toml"))) return "cargo run";
  if (existsSync(join(cwd, "go.mod"))) return "go run .";
  return null;
}

/** O shell do sistema com o comando como um argumento só (o comando é seu: é o que você digitaria no terminal). */
export function shellSpec(command: string, platform: NodeJS.Platform = process.platform): { file: string; args: string[] } {
  if (platform === "win32") return { file: "powershell.exe", args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command] };
  return { file: "/bin/sh", args: ["-c", command] };
}

interface Proc {
  info: ProcInfo;
  child: ChildProcess;
  partial: { out: string; err: string };
  pending: string[];
  timer: NodeJS.Timeout | null;
}

export interface ProcEvents {
  output(e: { id: string; lines: string[]; url?: string }): void;
  exit(e: { id: string; exitCode: number | null }): void;
}

export class ProcManager {
  private procs = new Map<string, Proc>();
  constructor(private events: ProcEvents) {}

  list(projectId: string): ProcInfo[] {
    return [...this.procs.values()].filter((p) => p.info.projectId === projectId).map((p) => ({ ...p.info, lines: [...p.info.lines] }));
  }

  get(id: string): ProcInfo | null {
    const p = this.procs.get(id);
    return p ? { ...p.info, lines: [...p.info.lines] } : null;
  }

  start(a: { projectId: string; kind: ProcInfo["kind"]; command: string; cwd: string }): ProcInfo {
    const command = a.command.trim();
    if (!command || command.length > 4_000 || /[\r\n\0]/.test(command)) throw new Error("comando inválido");
    // Os que já terminaram saem da lista; um app por projeto.
    for (const [id, p] of this.procs) if (p.info.projectId === a.projectId && !p.info.running) this.procs.delete(id);
    const mine = [...this.procs.values()].filter((p) => p.info.projectId === a.projectId);
    if (a.kind === "app" && mine.some((p) => p.info.kind === "app")) throw new Error("o app deste projeto já está rodando");
    if (mine.length >= MAX_PROCS_PER_PROJECT) throw new Error("comandos demais rodando neste projeto: pare algum antes");

    const spec = shellSpec(command);
    const child = spawn(spec.file, spec.args, {
      cwd: a.cwd,
      env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1", BROWSER: "none" },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    const info: ProcInfo = { id: randomUUID(), projectId: a.projectId, kind: a.kind, command, running: true, exitCode: null, url: null, startedAt: new Date().toISOString(), lines: [] };
    const proc: Proc = { info, child, partial: { out: "", err: "" }, pending: [], timer: null };
    this.procs.set(info.id, proc);
    const take = (which: "out" | "err") => (chunk: Buffer) => {
      const text = proc.partial[which] + chunk.toString("utf8");
      const parts = text.split(/\r?\n|\r/);
      proc.partial[which] = parts.pop() ?? "";
      this.push(proc, parts);
    };
    child.stdout?.on("data", take("out"));
    child.stderr?.on("data", take("err"));
    child.on("error", (err) => this.push(proc, [`não consegui rodar: ${err.message}`]));
    child.on("close", (code) => {
      this.push(proc, [proc.partial.out, proc.partial.err].filter(Boolean));
      proc.partial = { out: "", err: "" };
      this.flush(proc);
      info.running = false;
      info.exitCode = code;
      this.events.exit({ id: info.id, exitCode: code });
    });
    return { ...info, lines: [] };
  }

  private push(proc: Proc, lines: string[]) {
    for (const raw of lines) {
      const line = raw.replace(ANSI, "");
      const cut = line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}…` : line;
      proc.info.lines.push(cut);
      proc.pending.push(cut);
      if (!proc.info.url) {
        const url = localUrlOf(cut);
        if (url && isLocalUrl(url)) proc.info.url = url;
      }
    }
    if (proc.info.lines.length > MAX_LINES) proc.info.lines.splice(0, proc.info.lines.length - MAX_LINES);
    if (proc.pending.length && !proc.timer) proc.timer = setTimeout(() => this.flush(proc), FLUSH_MS);
  }

  private flush(proc: Proc) {
    if (proc.timer) clearTimeout(proc.timer);
    proc.timer = null;
    if (!proc.pending.length) return;
    const lines = proc.pending.splice(0).slice(-MAX_LINES);
    this.events.output({ id: proc.info.id, lines, ...(proc.info.url ? { url: proc.info.url } : {}) });
  }

  /** Para o processo e tudo o que ele abriu (o servidor de verdade costuma ser um filho do npm). */
  stop(id: string): void {
    const p = this.procs.get(id);
    if (!p) return;
    if (!p.info.running) {
      this.procs.delete(id);
      return;
    }
    killTree(p.child);
  }

  stopAll(): void {
    for (const p of this.procs.values()) if (p.info.running) killTree(p.child);
  }
}

function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => child.kill());
  } else {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
  }
}
