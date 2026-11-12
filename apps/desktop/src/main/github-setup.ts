import { spawn, type ChildProcess } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { findGh } from "./github";
import { findOnPath } from "./models";

// Assistente do GitHub: o Malha abre pull requests com o GitHub CLI (`gh`). Aqui ele descobre se o `gh` está
// instalado e conectado, instala pelo winget (o gerenciador de pacotes do Windows) e faz o login pelo navegador,
// com o código de uso único do GitHub. O token fica com o próprio `gh` (no cofre do Windows), nunca com o Malha.

export interface GitHubState {
  installed: boolean;
  version?: string;
  /** Dá para instalar pelo winget? */
  winget: boolean;
  loggedIn: boolean;
  account?: string;
}

function run(cmd: string, args: string[], timeoutMs = 20_000): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GH_NO_UPDATE_NOTIFIER: "1" } });
    let out = "";
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (out += d.toString()));
    child.on("error", (e) => (clearTimeout(timer), resolve({ code: -1, out: e.message })));
    child.on("close", (code) => (clearTimeout(timer), resolve({ code, out })));
  });
}

export function findWinget(env: NodeJS.ProcessEnv = process.env): string | null {
  if (process.platform !== "win32") return null;
  const onPath = findOnPath("winget", env);
  if (onPath) return onPath;
  // O winget é um "atalho de app" do Windows: o Node não consegue ler o arquivo, mas ele aparece na pasta
  const dir = env["LOCALAPPDATA"] && join(env["LOCALAPPDATA"], "Microsoft", "WindowsApps");
  try {
    return dir && readdirSync(dir).includes("winget.exe") ? join(dir, "winget.exe") : null;
  } catch {
    return null;
  }
}

/** A conta da saída de `gh auth status` (formatos novo e antigo); null se não estiver conectado. */
export function parseAuthStatus(out: string): string | null {
  const m = /Logged in to github\.com (?:account|as) ([A-Za-z0-9-]+)/.exec(out);
  return m?.[1] ?? null;
}

/** O código de uso único que o `gh auth login --web` mostra. */
export function parseDeviceCode(out: string): string | null {
  return /one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})/i.exec(out)?.[1]?.toUpperCase() ?? null;
}

export async function gitHubState(): Promise<GitHubState> {
  const gh = findGh();
  const winget = findWinget() !== null;
  if (!gh) return { installed: false, winget, loggedIn: false };
  const [v, auth] = await Promise.all([run(gh, ["--version"]), run(gh, ["auth", "status", "--hostname", "github.com"])]);
  const version = /gh version ([\d.]+)/.exec(v.out)?.[1];
  const account = auth.code === 0 ? parseAuthStatus(auth.out) : null;
  return { installed: true, winget, loggedIn: !!account || auth.code === 0, ...(version ? { version } : {}), ...(account ? { account } : {}) };
}

/** Instala o GitHub CLI pelo winget; o andamento chega linha a linha. O Windows pode pedir permissão de administrador. */
export function installGh(onLog: (line: string) => void): Promise<void> {
  const winget = findWinget();
  if (!winget) return Promise.reject(new Error("o winget não está disponível: instale o GitHub CLI pelo site"));
  return new Promise((resolve, reject) => {
    const child = spawn(
      winget,
      ["install", "--id", "GitHub.cli", "-e", "--source", "winget", "--accept-package-agreements", "--accept-source-agreements", "--disable-interactivity"],
      { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    const lines = (d: Buffer) =>
      d
        .toString()
        .split(/\r?\n|\r/)
        .map((l) => l.replace(/[█▒░]+/g, "").trim())
        .filter((l) => l.length > 2 && !/^[-\\|/]$/.test(l))
        .forEach(onLog);
    child.stdout.on("data", lines);
    child.stderr.on("data", lines);
    child.on("error", reject);
    child.on("close", (code) => {
      // 0 = instalou; -1978335189 (0x8A15002B) = já estava instalado e sem atualização
      if (code === 0 || code === -1978335189 || findGh()) resolve();
      else reject(new Error(`o winget terminou com o código ${code}`));
    });
  });
}

let login: ChildProcess | null = null;

/**
 * Entra no GitHub pelo navegador: o `gh` mostra um código de uso único, você cola em github.com/login/device e
 * autoriza. Depois configura o git para usar essa conta ao enviar branches (`gh auth setup-git`).
 */
export function loginGh(onCode: (code: string) => void, onLog: (line: string) => void): Promise<void> {
  const gh = findGh();
  if (!gh) return Promise.reject(new Error("instale o GitHub CLI primeiro"));
  login?.kill();
  return new Promise((resolve, reject) => {
    const child = spawn(gh, ["auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--web", "--skip-ssh-key"], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, GH_NO_UPDATE_NOTIFIER: "1", BROWSER: "none" },
    });
    login = child;
    let sent = false;
    let all = "";
    const read = (d: Buffer) => {
      const text = d.toString();
      all += text;
      const code = parseDeviceCode(all);
      if (code && !sent) {
        sent = true;
        onCode(code);
        // "Press Enter to open github.com in your browser": o Malha abre a página ele mesmo
        child.stdin?.write("\n");
      }
      for (const l of text.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) if (!/token/i.test(l)) onLog(l);
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", reject);
    child.on("close", async (code) => {
      if (login === child) login = null;
      if (code !== 0) return reject(new Error(code === null ? "login cancelado" : `o login não terminou (${all.split("\n").filter(Boolean).pop()?.trim() ?? code})`));
      await run(gh, ["auth", "setup-git", "--hostname", "github.com"]);
      resolve();
    });
  });
}

export function cancelLoginGh(): void {
  login?.kill();
  login = null;
}
