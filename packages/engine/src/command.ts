import { spawn, type ChildProcess } from "node:child_process";

export interface CommandOutput {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

const MAX_CAPTURE = 64 * 1024;

/**
 * Encerra o processo E os filhos dele. Com `shell: true`, `child.kill()` só mata o shell: o comando de
 * verdade (node, npm, um servidor de testes…) seguiria rodando, prendendo arquivos da pasta de trabalho.
 */
export function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => child.kill());
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL"); // o processo foi criado como líder de grupo (detached)
  } catch {
    child.kill("SIGKILL");
  }
}

/**
 * Roda um comando de shell no `cwd`. Não lança em exit != 0: o código de saída
 * vira dado (`ok`, `exitCode`) para as arestas decidirem (ex.: testes falharam → volta ao dev).
 * Cancelar (signal) ou estourar o tempo encerra a árvore de processos; cancelar rejeita a promise.
 */
export function runCommand(
  command: string,
  opts: { cwd: string; timeoutMs?: number; signal?: AbortSignal; env?: NodeJS.ProcessEnv },
): Promise<CommandOutput> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      cwd: opts.cwd,
      env: opts.env,
      shell: true,
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    const cap = (s: string, d: Buffer) => (s.length >= MAX_CAPTURE ? s : (s + d.toString()).slice(0, MAX_CAPTURE));
    child.stdout.on("data", (d: Buffer) => (stdout = cap(stdout, d)));
    child.stderr.on("data", (d: Buffer) => (stderr = cap(stderr, d)));

    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          killTree(child);
        }, opts.timeoutMs)
      : undefined;
    const onAbort = () => {
      aborted = true;
      killTree(child);
    };
    if (opts.signal?.aborted) onAbort();
    else opts.signal?.addEventListener("abort", onAbort, { once: true });

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
    };
    child.on("error", (e) => {
      cleanup();
      reject(e);
    });
    child.on("close", (code) => {
      cleanup();
      if (aborted) return reject(new Error("comando cancelado"));
      resolve({ ok: code === 0 && !timedOut, exitCode: code, stdout, stderr, timedOut });
    });
  });
}
