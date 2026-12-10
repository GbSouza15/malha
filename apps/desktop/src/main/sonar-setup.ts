import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { runCommand } from "@malha/engine";

// Assistente do SonarQube: sobe o servidor no Docker deste computador e gera o token, sem a pessoa abrir terminal.
// Tudo aqui roda só quando a pessoa clica no assistente.

export const SONAR_CONTAINER = "malha-sonarqube";
export const SONAR_IMAGE = "sonarqube:community";
const SONAR_VOLUME = "malha-sonarqube-data";
/** Nome que a versão antiga do texto de ajuda sugeria: se existir, é reaproveitado. */
const OLD_CONTAINER = "sonarqube";

export interface DockerState {
  /** O comando `docker` existe (no PATH ou na instalação padrão do Docker Desktop). */
  installed: boolean;
  /** O Docker responde (o Docker Desktop está aberto). */
  running: boolean;
  /** Dá para abrir o Docker Desktop pelo app. */
  canOpenDesktop: boolean;
  container: { name: string; state: "running" | "stopped"; status?: string } | null;
  /** A imagem do SonarQube já foi baixada (senão a primeira vez baixa ~1 GB). */
  image: boolean;
}

export function dockerDesktopExe(env: NodeJS.ProcessEnv = process.env): string | null {
  const dirs = [env["ProgramFiles"], env["ProgramW6432"], "C:\\Program Files"].filter(Boolean) as string[];
  for (const d of dirs) {
    const exe = join(d, "Docker", "Docker", "Docker Desktop.exe");
    if (existsSync(exe)) return exe;
  }
  return null;
}

/** "malha-sonarqube|running|Up 3 hours" → o container que o app usa (o terceiro campo é opcional). */
export function parseContainers(stdout: string): DockerState["container"] {
  const rows = stdout
    .split(/\r?\n/)
    .map((l) => l.trim().split("|"))
    .filter((r) => (r.length === 2 || r.length === 3) && (r[0] === SONAR_CONTAINER || r[0] === OLD_CONTAINER));
  const row = rows.find((r) => r[0] === SONAR_CONTAINER) ?? rows[0];
  if (!row) return null;
  return { name: row[0]!, state: row[1] === "running" ? "running" : "stopped", ...(row[2] ? { status: row[2].slice(0, 80) } : {}) };
}

const docker = (args: string, timeoutMs = 20_000) => runCommand(`docker ${args}`, { cwd: process.cwd(), timeoutMs }).catch(() => null);

export async function dockerState(findOnPath: (name: string) => string | null | undefined): Promise<DockerState> {
  const desktop = dockerDesktopExe();
  const installed = !!findOnPath("docker") || !!desktop;
  const base: DockerState = { installed, running: false, canOpenDesktop: !!desktop, container: null, image: false };
  if (!installed) return base;
  const info = await docker("info --format {{.ServerVersion}}", 15_000);
  if (!info?.ok) return base;
  const ps = await docker('ps -a --format "{{.Names}}|{{.State}}|{{.Status}}"');
  const img = await docker(`image inspect ${SONAR_IMAGE} --format {{.Id}}`);
  return { ...base, running: true, container: parseContainers(ps?.stdout ?? ""), image: !!img?.ok };
}

export function openDockerDesktop(): void {
  const exe = dockerDesktopExe();
  if (!exe) throw new Error("não achei o Docker Desktop neste computador");
  spawn(exe, [], { detached: true, stdio: "ignore", windowsHide: false }).unref();
}

/**
 * Liga o SonarQube: reaproveita o container se ele existir; senão baixa a imagem (avisando o andamento) e cria
 * o container na porta 9000, com os dados num volume (sobrevivem a recriar o container).
 */
export async function startSonarContainer(onLine: (line: string) => void, signal?: AbortSignal): Promise<void> {
  const state = await dockerState(() => "docker");
  if (!state.running) throw new Error("o Docker não está rodando: abra o Docker Desktop e espere ele ficar pronto");
  if (state.container) {
    if (state.container.state === "running") return;
    onLine(`Ligando o container ${state.container.name}…`);
    const r = await docker(`start ${state.container.name}`, 60_000);
    if (!r?.ok) throw new Error(`o Docker não ligou o container: ${(r?.stderr || r?.stdout || "").trim().slice(0, 300)}`);
    return;
  }
  if (!state.image) {
    onLine("Baixando a imagem do SonarQube (só na primeira vez, cerca de 1 GB)…");
    await new Promise<void>((resolve, reject) => {
      const child = spawn("docker", ["pull", SONAR_IMAGE], { windowsHide: true });
      let last = "";
      const relay = (buf: Buffer) => {
        for (const l of buf.toString().split(/\r?\n/)) {
          const t = l.trim();
          if (t && t !== last) onLine((last = t));
        }
      };
      child.stdout.on("data", relay);
      child.stderr.on("data", relay);
      signal?.addEventListener("abort", () => child.kill(), { once: true });
      child.on("error", reject);
      child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`não consegui baixar a imagem (${last || `código ${code}`})`))));
    });
  }
  onLine("Criando o container malha-sonarqube na porta 9000…");
  const r = await docker(`run -d --name ${SONAR_CONTAINER} -p 9000:9000 -v ${SONAR_VOLUME}:/opt/sonarqube/data ${SONAR_IMAGE}`, 120_000);
  if (!r?.ok) {
    const err = (r?.stderr || r?.stdout || "").trim();
    throw new Error(/port is already allocated|address already in use/i.test(err) ? "a porta 9000 já está em uso por outro programa" : `o Docker não criou o container: ${err.slice(0, 300)}`);
  }
}

/** Liga, para ou reinicia o container do SonarQube que já existe (o assistente é quem cria). */
export async function sonarContainer(action: "start" | "stop" | "restart"): Promise<DockerState> {
  const state = await dockerState(() => "docker");
  if (!state.running) throw new Error("o Docker não está rodando: abra o Docker Desktop e espere ele ficar pronto");
  if (!state.container) throw new Error("ainda não há um SonarQube no Docker: use o assistente para criar");
  const r = await docker(`${action} ${state.container.name}`, 90_000);
  if (!r?.ok) throw new Error(`o Docker não conseguiu: ${(r?.stderr || r?.stdout || "").trim().slice(0, 300)}`);
  return dockerState(() => "docker");
}

/** Como está o servidor: fora do ar, iniciando ou pronto. */
export async function sonarServerStatus(url: string): Promise<{ state: "down" | "starting" | "up"; detail?: string; version?: string }> {
  try {
    const res = await fetch(`${url.replace(/\/+$/, "")}/api/system/status`, { signal: AbortSignal.timeout(5000), redirect: "error" });
    const body = (await res.json().catch(() => ({}))) as { status?: string; version?: string };
    if (body.status === "UP") return { state: "up", version: body.version };
    return { state: "starting", detail: body.status ?? `HTTP ${res.status}` };
  } catch {
    return { state: "down" };
  }
}

/**
 * Gera um token de usuário com o login da pessoa. A senha vai só nesta chamada, para o próprio servidor dela,
 * e não é guardada em lugar nenhum.
 */
export async function generateSonarToken(url: string, login: string, password: string, now = new Date()): Promise<string> {
  const base = url.replace(/\/+$/, "");
  const auth = `Basic ${Buffer.from(`${login}:${password}`).toString("base64")}`;
  const stamp = now.toISOString().slice(0, 16).replace(/[-:T]/g, "");
  const body = new URLSearchParams({ name: `malha-${stamp}`, type: "USER_TOKEN" });
  let res: Response;
  try {
    res = await fetch(`${base}/api/user_tokens/generate`, {
      method: "POST",
      headers: { authorization: auth, "content-type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(15_000),
      redirect: "error",
    });
  } catch {
    throw new Error(`não consegui falar com o SonarQube em ${base}`);
  }
  if (res.status === 401) throw new Error("login ou senha errados (no primeiro acesso, troque a senha admin no navegador antes)");
  if (res.status === 403) throw new Error("este usuário não pode gerar tokens");
  const data = (await res.json().catch(() => ({}))) as { token?: string; errors?: Array<{ msg?: string }> };
  if (!res.ok || !data.token) throw new Error(data.errors?.[0]?.msg ?? `o SonarQube respondeu ${res.status}`);
  return data.token;
}
