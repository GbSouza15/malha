import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { killTree, type CommandOutput } from "./command.js";
import { git } from "./git.js";
import type { CheckResult } from "./types.js";

// Verificação "SonarQube": analisa o projeto num servidor SonarQube do próprio usuário (ex.: o Community Build
// no Docker) com o SonarScanner e lê o resultado pela API do servidor. Cada análise substitui a anterior no
// mesmo projeto; a comparação antes × depois é pelo número de problemas e pelo quality gate. Os problemas
// criados na última análise são os que as mudanças trouxeram (o SCM fica desligado, então a data de criação de
// um problema novo é a da análise).
//
// Com branches liberados no servidor (edições pagas, ou o plugin da comunidade), a análise depois das
// mudanças vai para um branch próprio da run e o "antes" fica no branch principal.

export interface SonarServer {
  url: string;
  token?: string;
  /**
   * O servidor aceita `sonar.branch.name` (edições pagas, ou o Community com o plugin de branches da comunidade).
   * A API não diz isso no Community, então quem liga é o usuário.
   */
  branches?: boolean;
  /**
   * Uma análise por vez neste servidor (padrão: ligada). Sem branches, várias execuções do mesmo repositório
   * escrevem no mesmo projeto: com a fila, cada uma analisa e lê o próprio resultado antes da próxima começar. Com
   * ou sem branches, evita vários scanners (Java, centenas de MB cada) rodando juntos. O Community processa uma
   * análise por vez de qualquer jeito, então a fila quase não atrasa.
   */
  queue?: boolean;
  /** Padrões a mais para deixar fora da análise (ex.: "dist/**" ou "*.min.js"), escolhidos pela pessoa. */
  exclusions?: string[];
}

export const DEFAULT_SONAR_URL = "http://localhost:9000";
const SCANNER_IMAGE = "sonarsource/sonar-scanner-cli";
const SCANNER_CACHE_VOLUME = "malha-sonar-scanner-cache";
const DEFAULT_EXCLUSIONS = "**/node_modules/**,**/.venv/**,**/venv/**,**/dist/**,**/build/**,**/out/**,**/coverage/**,**/.git/**";
const MAX_PROBLEMS = 15;
/** Um padrão de exclusão do SonarQube: só caracteres de caminho e curingas (vai na linha de comando do scanner). */
export const SONAR_EXCLUSION = /^[\w\-./*?]{1,200}$/;
export const MAX_SONAR_EXCLUSIONS = 30;

/**
 * O `sonar.exclusions` da análise: sem arquivo de configuração no projeto, o padrão do Malha mais os da pessoa. Com o
 * arquivo, valem os dele mais os da pessoa (se os dele não forem só padrões simples, fica só o arquivo).
 */
export function sonarExclusions(extra: string[] | undefined, file: { has: boolean; exclusions?: string }): string | null {
  const mine = (extra ?? []).map((e) => e.trim()).filter((e) => SONAR_EXCLUSION.test(e)).slice(0, MAX_SONAR_EXCLUSIONS);
  if (!file.has) return [DEFAULT_EXCLUSIONS, ...mine].join(",");
  if (!mine.length) return null;
  const theirs = (file.exclusions ?? "").split(",").map((e) => e.trim()).filter(Boolean);
  if (!theirs.every((e) => SONAR_EXCLUSION.test(e))) return null;
  return [...theirs, ...mine].join(",");
}

/** O servidor das opções da run; senão SONAR_HOST_URL/SONAR_TOKEN do ambiente; senão o endereço padrão. */
export function resolveSonarServer(server: SonarServer | undefined, env: NodeJS.ProcessEnv = process.env): SonarServer {
  const url = (server?.url?.trim() || env["SONAR_HOST_URL"]?.trim() || DEFAULT_SONAR_URL).replace(/\/+$/, "");
  const token = server?.token?.trim() || env["SONAR_TOKEN"]?.trim() || undefined;
  return {
    url,
    token,
    branches: server?.branches ?? env["MALHA_SONAR_BRANCHES"] === "1",
    queue: server?.queue ?? env["MALHA_SONAR_QUEUE"] !== "0",
    ...(server?.exclusions?.length ? { exclusions: server.exclusions } : {}),
  };
}

/** O fim da última análise na fila de cada servidor. */
const sonarQueues = new Map<string, Promise<void>>();

/**
 * Roda `fn` na fila do servidor: espera as análises anteriores terminarem (ou a execução ser cancelada) e só então
 * começa. `onWait` avisa quando precisou esperar. Quem é cancelado enquanto espera sai da fila sem travar os outros.
 */
export async function inSonarQueue<T>(key: string, fn: () => Promise<T>, o: { signal?: AbortSignal; onWait?: () => void } = {}): Promise<T> {
  const before = sonarQueues.get(key);
  let release!: () => void;
  const mine = new Promise<void>((r) => (release = r));
  const tail = (before ?? Promise.resolve()).then(() => mine);
  sonarQueues.set(key, tail);
  try {
    if (before) {
      o.onWait?.();
      await new Promise<void>((resolve, reject) => {
        if (o.signal?.aborted) return reject(o.signal.reason ?? new Error("cancelado"));
        const onAbort = () => reject(o.signal?.reason ?? new Error("cancelado"));
        o.signal?.addEventListener("abort", onAbort, { once: true });
        void before.then(() => {
          o.signal?.removeEventListener("abort", onAbort);
          resolve();
        });
      });
    }
    return await fn();
  } finally {
    release();
    if (sonarQueues.get(key) === tail) sonarQueues.delete(key);
  }
}

class SonarApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

async function api<T>(server: SonarServer, path: string, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (server.token) headers["authorization"] = `Bearer ${server.token}`;
  let res: Response;
  try {
    const timeout = AbortSignal.timeout(15_000);
    res = await fetch(`${server.url}${path}`, { headers, signal: signal ? AbortSignal.any([signal, timeout]) : timeout, redirect: "error" });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new SonarApiError(`não consegui falar com o SonarQube em ${server.url}; ele está ligado?`);
  }
  if (res.status === 401 || res.status === 403) {
    throw new SonarApiError("o SonarQube recusou o token; gere outro em My Account → Security", res.status);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    const msg = /"msg"\s*:\s*"([^"]+)"/.exec(body)?.[1];
    throw new SonarApiError(`o SonarQube respondeu ${res.status} em ${path.split("?")[0]}${msg ? `: ${msg}` : ""}`, res.status);
  }
  return (await res.json()) as T;
}

/**
 * Se o servidor aceita análise de branches: "native" (edições pagas), "plugin" (Community com o plugin de branches da
 * comunidade), "none" (Community sem o plugin) ou "unknown" (o token não pode listar os plugins).
 */
export type SonarBranchSupport = "native" | "plugin" | "none" | "unknown";
export type SonarConnection = { ok: true; version: string; edition: string; branches?: SonarBranchSupport } | { ok: false; reason: string };

/** A chave do plugin de branches da comunidade (mc1arke) em /api/plugins/installed. */
const BRANCH_PLUGIN_KEY = "communitybranch";

/**
 * Confere se o servidor está no ar e se o token vale. Usado antes de cada análise e no "Testar" das Configurações
 * (esse com `detectBranches`, para dizer se a opção de branches vai funcionar).
 */
export async function checkSonarServer(server: SonarServer, signal?: AbortSignal, o: { detectBranches?: boolean } = {}): Promise<SonarConnection> {
  const bad = sonarUrlProblem(server.url);
  if (bad) return { ok: false, reason: bad };
  try {
    const sys = await api<{ status?: string; version?: string }>(server, "/api/system/status", signal);
    if (sys.status !== "UP") {
      return { ok: false, reason: `o SonarQube ainda não está pronto (${sys.status ?? "sem status"}); espere ele terminar de iniciar` };
    }
    if (!server.token) return { ok: false, reason: "falta o token do SonarQube; configure em Configurações" };
    const auth = await api<{ valid?: boolean }>(server, "/api/authentication/validate", signal);
    if (!auth.valid) return { ok: false, reason: "o SonarQube recusou o token; gere outro em My Account → Security" };
    const nav = await api<{ edition?: string }>(server, "/api/navigation/global", signal).catch(() => ({ edition: undefined }));
    const edition = nav.edition ?? "?";
    if (!o.detectBranches) return { ok: true, version: sys.version ?? "?", edition };
    let branches: SonarBranchSupport;
    if (edition !== "community" && edition !== "?") branches = "native";
    else {
      // Listar plugins pede permissão de administrador; sem ela, não dá para saber
      const plugins = await api<{ plugins?: Array<{ key?: string }> }>(server, "/api/plugins/installed", signal).catch(() => null);
      branches = !plugins ? "unknown" : plugins.plugins?.some((p) => p.key?.toLowerCase().includes(BRANCH_PLUGIN_KEY)) ? "plugin" : "none";
    }
    return { ok: true, version: sys.version ?? "?", edition, branches };
  } catch (err) {
    if (signal?.aborted) throw err;
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * O endereço do servidor vai para a linha de comando do scanner: precisa ser um http(s) de verdade, sem espaços,
 * aspas nem caracteres que um shell interpretaria. Devolve o problema, ou null se está tudo certo.
 */
export function sonarUrlProblem(url: string): string | null {
  const invalid = `endereço do SonarQube inválido: ${url.slice(0, 200)}`;
  if (!url || /[\s"'`$&|;<>()^%!\\]/.test(url)) return invalid;
  try {
    const u = new URL(url);
    return (u.protocol === "http:" || u.protocol === "https:") && u.hostname ? null : invalid;
  } catch {
    return invalid;
  }
}

/** O que o SonarQube aceita numa chave de projeto (e nada que um shell interprete). */
const PROJECT_KEY = /^[A-Za-z0-9_.:-]{1,400}$/;
const BRANCH_NAME = /^[A-Za-z0-9_./-]{1,200}$/;

/** Lê `chave=valor` de um sonar-project.properties. */
export function readSonarProperties(cwd: string): Record<string, string> {
  const file = join(cwd, "sonar-project.properties");
  if (!existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*([\w.-]+)\s*[=:]\s*(.*?)\s*$/.exec(line);
    if (m && !line.trimStart().startsWith("#")) out[m[1]!] = m[2]!;
  }
  return out;
}

/**
 * A chave do projeto no SonarQube: a do sonar-project.properties, senão "malha_" + o nome da pasta do
 * repositório. Num worktree, o nome vem do repositório original, para o antes e o depois caírem no mesmo projeto.
 */
export async function sonarProjectKey(cwd: string): Promise<string> {
  const fromFile = readSonarProperties(cwd)["sonar.projectKey"];
  if (fromFile) {
    // O arquivo vem do repositório (de quem quer que o tenha escrito) e a chave vai para a linha de comando.
    if (!PROJECT_KEY.test(fromFile)) {
      throw new Error(
        `a chave do projeto no sonar-project.properties é inválida ("${fromFile.slice(0, 80)}"): use só letras, números e _ . : - (até 400 caracteres)`,
      );
    }
    return fromFile;
  }
  let name = basename(cwd);
  try {
    const r = await git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const common = r.code === 0 ? r.stdout.trim() : "";
    if (common) name = basename(common) === ".git" ? basename(dirname(common)) : basename(common).replace(/\.git$/, "");
  } catch {
    // sem git: fica o nome da pasta
  }
  return `malha_${name.replace(/[^A-Za-z0-9_.-]+/g, "_") || "projeto"}`;
}

export type SonarScanner = { mode: "native"; exe: string } | { mode: "docker"; exe: string };

/** O SonarScanner instalado; senão o Docker (com a imagem oficial do scanner); senão nada. */
export function findSonarScanner(find: (name: string) => string | null): SonarScanner | null {
  const native = find("sonar-scanner");
  if (native) return { mode: "native", exe: native };
  const docker = find("docker");
  return docker ? { mode: "docker", exe: docker } : null;
}

/** Dentro de um container, "localhost" é o próprio container: o servidor do usuário está no host. */
export function dockerReachableUrl(url: string): string {
  return url.replace(/^(https?:\/\/)(localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/i, "$1host.docker.internal");
}

/** Como o comando aparece no log (só para ler; a execução usa a lista de argumentos, sem shell). */
const shown = (a: string) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);

export interface ScannerInvocation {
  exe: string;
  args: string[];
  /** O comando por extenso, para o log e o resultado da verificação. */
  display: string;
}

/**
 * O comando do scanner, como lista de argumentos (nada passa por um shell). O token NUNCA entra na linha de
 * comando (que aparece no log): vai pela variável SONAR_TOKEN.
 */
export function scannerCommand(
  scanner: SonarScanner,
  p: { cwd: string; workDir: string; serverUrl: string; projectKey: string; branch?: string; hasPropertiesFile: boolean; containerName: string; exclusions?: string[]; fileExclusions?: string },
): ScannerInvocation {
  // Defesa extra: vale mesmo para quem chamar sem passar pelas validações de antes.
  const badUrl = sonarUrlProblem(p.serverUrl);
  if (badUrl) throw new Error(badUrl);
  if (!PROJECT_KEY.test(p.projectKey)) throw new Error(`chave de projeto do SonarQube inválida: ${p.projectKey.slice(0, 80)}`);
  if (p.branch !== undefined && !BRANCH_NAME.test(p.branch)) throw new Error(`nome de branch do SonarQube inválido: ${p.branch.slice(0, 80)}`);
  const excl = sonarExclusions(p.exclusions, { has: p.hasPropertiesFile, exclusions: p.fileExclusions });
  const props = [
    `-Dsonar.projectKey=${p.projectKey}`,
    // Sem SCM: não depende do .git (que num worktree aponta para fora da pasta) e a data de um problema novo é a da análise.
    "-Dsonar.scm.disabled=true",
    ...(excl ? [`-Dsonar.exclusions=${excl}`] : []),
    ...(p.branch ? [`-Dsonar.branch.name=${p.branch}`] : []),
  ];
  const args =
    scanner.mode === "native"
      ? [`-Dsonar.host.url=${p.serverUrl}`, `-Dsonar.working.directory=${p.workDir}`, ...props]
      : [
          "run",
          "--rm",
          "--name",
          p.containerName,
          "--add-host=host.docker.internal:host-gateway",
          "-e",
          `SONAR_HOST_URL=${dockerReachableUrl(p.serverUrl)}`,
          "-e",
          "SONAR_TOKEN",
          "-v",
          `${p.cwd}:/usr/src`,
          "-v",
          `${p.workDir}:/tmp/malha-scan`,
          // Os analisadores baixados do servidor ficam num volume: a segunda análise não baixa tudo de novo.
          "-v",
          `${SCANNER_CACHE_VOLUME}:/opt/sonar-scanner/.sonar/cache`,
          SCANNER_IMAGE,
          "-Dsonar.working.directory=/tmp/malha-scan",
          ...props,
        ];
  return { exe: scanner.exe, args, display: [scanner.exe, ...args].map(shown).join(" ") };
}

// ── Rodar sem shell ─────────────────────────────────────────────────────

// Os caracteres que o cmd.exe interpreta (a mesma lista do cross-spawn).
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

/** Um argumento para o cmd.exe repassar intacto a um .bat/.cmd que o encaminha com %* (por isso o escape duplo). */
export function cmdEscapeArg(arg: string): string {
  if (/[\r\n\0]/.test(arg)) throw new Error("argumento com quebra de linha não pode passar pelo cmd.exe");
  // Regras do Windows para aspas e barras invertidas; depois, cada caractere especial do cmd ganha um ^ (duas vezes).
  const quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
  return quoted.replace(CMD_META, "^$1").replace(CMD_META, "^$1");
}

/**
 * Como disparar `exe` com `args` sem shell. Só um .bat/.cmd no Windows precisa do cmd.exe: aí cada argumento vai
 * escapado (um `&` num caminho não vira um segundo comando).
 */
export function argvSpawnSpec(exe: string, args: string[], platform: NodeJS.Platform = process.platform): { command: string; args: string[]; verbatim: boolean } {
  if (platform !== "win32" || !/\.(cmd|bat)$/i.test(exe)) return { command: exe, args, verbatim: false };
  const line = [exe.replace(CMD_META, "^$1"), ...args.map(cmdEscapeArg)].join(" ");
  return { command: process.env["ComSpec"] ?? "cmd.exe", args: ["/d", "/s", "/c", `"${line}"`], verbatim: true };
}

const MAX_CAPTURE = 64 * 1024;

/** Como o `runCommand`, mas com a lista de argumentos e sem shell. */
function runArgv(exe: string, args: string[], opts: { cwd: string; timeoutMs?: number; signal?: AbortSignal; env?: NodeJS.ProcessEnv }): Promise<CommandOutput> {
  return new Promise((resolve, reject) => {
    const spec = argvSpawnSpec(exe, args);
    const child = spawn(spec.command, spec.args, {
      cwd: opts.cwd,
      env: opts.env,
      windowsHide: true,
      windowsVerbatimArguments: spec.verbatim,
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

/** O report-task.txt que o scanner deixa na pasta de trabalho: diz qual tarefa o servidor vai processar. */
export function parseReportTask(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

export interface SonarIssue {
  rule?: string;
  severity?: string;
  component?: string;
  line?: number;
  message?: string;
  creationDate?: string;
  /** "BUG", "VULNERABILITY" ou "CODE_SMELL" (servidores novos também mandam `impacts`). */
  type?: string;
  impacts?: Array<{ softwareQuality?: string; severity?: string }>;
}

const SEVERITY: Record<string, string> = {
  BLOCKER: "bloqueante",
  CRITICAL: "crítico",
  HIGH: "alto",
  MAJOR: "importante",
  MEDIUM: "médio",
  MINOR: "menor",
  LOW: "baixo",
  INFO: "info",
};

/** "src/a.ts:4: [importante] Remove this unused variable (typescript:S1481)" */
export function formatSonarIssue(i: SonarIssue): string {
  const file = i.component?.replace(/^[^:]+:/, "");
  const where = [file, i.line].filter((x) => x !== undefined && x !== "").join(":");
  const sev = i.impacts?.[0]?.severity ?? i.severity;
  const tag = sev ? `[${SEVERITY[sev] ?? sev.toLowerCase()}] ` : "";
  return `${where ? `${where}: ` : ""}${tag}${i.message ?? "(sem mensagem)"}${i.rule ? ` (${i.rule})` : ""}`;
}

/** Problemas criados nesta análise primeiro (marcados "novo"); sem nenhum novo, os mais recentes. */
export function sonarProblems(issues: SonarIssue[], analysisStart: number | null): { fresh: number; problems: string[] } {
  const isNew = (i: SonarIssue) => analysisStart !== null && i.creationDate !== undefined && Date.parse(i.creationDate) >= analysisStart;
  const fresh = issues.filter(isNew);
  const list = fresh.length ? fresh.map((i) => `novo: ${formatSonarIssue(i)}`) : issues.map(formatSonarIssue);
  return { fresh: fresh.length, problems: list.slice(0, MAX_PROBLEMS) };
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(signal.reason ?? new Error("cancelado"));
      },
      { once: true },
    );
  });

export interface SonarAnalysisOptions {
  server: SonarServer;
  find: (name: string) => string | null;
  timeoutMs: number;
  signal?: AbortSignal;
  /** Nome do branch da análise, quando o servidor aceita branches (o "antes" vai sem, no principal). */
  branch?: string;
}

type Base = Pick<CheckResult, "key" | "kind" | "label">;

/** Analisa `cwd` no SonarQube e devolve o resultado como uma verificação (na fila do servidor, se ligada). */
export async function runSonarAnalysis(base: Base, cwd: string, o: SonarAnalysisOptions): Promise<CheckResult> {
  if (o.server.queue === false) return analyzeNow(base, cwd, o);
  let waitedFrom: number | null = null;
  const r = await inSonarQueue(o.server.url, () => analyzeNow(base, cwd, o), { signal: o.signal, onWait: () => (waitedFrom = Date.now()) });
  // Esperou outra análise terminar: fica dito no resultado (o tempo da verificação conta só a análise dela)
  return waitedFrom !== null ? { ...r, queuedMs: Date.now() - waitedFrom - r.durationMs } : r;
}

async function analyzeNow(base: Base, cwd: string, o: SonarAnalysisOptions): Promise<CheckResult> {
  const started = Date.now();
  const elapsed = () => Date.now() - started;
  const skip = (why: string): CheckResult => ({ ...base, command: null, skipped: why, ok: true, exitCode: null, durationMs: 0, metrics: {}, problems: [] });
  const fail = (command: string | null, problems: string[], exitCode: number | null = null): CheckResult => ({
    ...base,
    command,
    ok: false,
    exitCode,
    durationMs: elapsed(),
    metrics: {},
    problems,
  });

  const scanner = findSonarScanner(o.find);
  if (!scanner) return skip("sem o SonarScanner nem o Docker neste computador");
  const conn = await checkSonarServer(o.server, o.signal);
  if (!conn.ok) return skip(conn.reason);

  let projectKey: string;
  try {
    projectKey = await sonarProjectKey(cwd);
  } catch (err) {
    return fail(null, [err instanceof Error ? err.message : String(err)]);
  }
  const branch = o.server.branches ? o.branch : undefined;
  const containerName = `malha-scan-${Math.random().toString(36).slice(2, 10)}`;
  const workDir = mkdtempSync(join(tmpdir(), "malha-sonar-"));
  let invocation: ScannerInvocation;
  try {
    invocation = scannerCommand(scanner, {
      cwd,
      workDir,
      serverUrl: o.server.url,
      projectKey,
      branch,
      hasPropertiesFile: existsSync(join(cwd, "sonar-project.properties")),
      fileExclusions: readSonarProperties(cwd)["sonar.exclusions"],
      exclusions: o.server.exclusions,
      containerName,
    });
  } catch (err) {
    rmSync(workDir, { recursive: true, force: true });
    return fail(null, [err instanceof Error ? err.message : String(err)]);
  }
  const command = invocation.display;
  const deadline = started + o.timeoutMs;

  try {
    const out = await runArgv(invocation.exe, invocation.args, {
      cwd,
      timeoutMs: o.timeoutMs,
      signal: o.signal,
      env: { ...process.env, SONAR_TOKEN: o.server.token, SONAR_HOST_URL: o.server.url },
    }).catch((err: unknown) => {
      if (scanner.mode === "docker") removeContainer(scanner.exe, containerName);
      throw err;
    });
    if (out.timedOut) {
      if (scanner.mode === "docker") removeContainer(scanner.exe, containerName);
      return fail(command, [`a análise passou do tempo limite (${Math.round(o.timeoutMs / 1000)} s)`], out.exitCode);
    }
    const reportFile = join(workDir, "report-task.txt");
    if (!out.ok || !existsSync(reportFile)) {
      return fail(command, scannerErrors(`${out.stdout}\n${out.stderr}`, scanner), out.exitCode);
    }
    const ceTaskId = parseReportTask(readFileSync(reportFile, "utf8"))["ceTaskId"];
    if (!ceTaskId) return fail(command, ["o scanner terminou sem dizer qual tarefa o servidor vai processar"]);

    // O servidor processa a análise em segundo plano: espera terminar.
    let task: { status?: string; errorMessage?: string; startedAt?: string; submittedAt?: string } = {};
    while (true) {
      task = (await api<{ task?: typeof task }>(o.server, `/api/ce/task?id=${encodeURIComponent(ceTaskId)}`, o.signal)).task ?? {};
      if (task.status === "SUCCESS" || task.status === "FAILED" || task.status === "CANCELED") break;
      if (Date.now() > deadline) return fail(command, ["o SonarQube não terminou de processar a análise a tempo"]);
      await sleep(1000, o.signal);
    }
    if (task.status !== "SUCCESS") return fail(command, [`o SonarQube não processou a análise: ${task.errorMessage ?? task.status}`]);

    const scope = `${branch ? `&branch=${encodeURIComponent(branch)}` : ""}`;
    const issues = await api<{ total?: number; issues?: SonarIssue[] }>(
      o.server,
      `/api/issues/search?components=${encodeURIComponent(projectKey)}&resolved=false&ps=100&s=CREATION_DATE&asc=false${scope}`,
      o.signal,
    );
    const gate = await api<{ projectStatus?: { status?: string } }>(
      o.server,
      `/api/qualitygates/project_status?projectKey=${encodeURIComponent(projectKey)}${scope}`,
      o.signal,
    ).catch(() => ({ projectStatus: { status: "NONE" } }));

    const total = issues.total ?? issues.issues?.length ?? 0;
    // O scanner começa a análise antes de enviar: o que foi criado a partir do início desta verificação é novo.
    const { fresh, problems } = sonarProblems(issues.issues ?? [], started - 5_000);
    const gateStatus = gate.projectStatus?.status ?? "NONE";
    const head = gateStatus === "ERROR" ? ["o quality gate do SonarQube reprovou o projeto"] : [];
    return {
      ...base,
      command,
      ok: gateStatus !== "ERROR",
      exitCode: out.exitCode,
      durationMs: elapsed(),
      metrics: { findings: total },
      problems: [...head, ...(fresh || gateStatus === "ERROR" ? problems : [])].slice(0, MAX_PROBLEMS),
      sonar: { projectKey, url: `${o.server.url}/dashboard?id=${encodeURIComponent(projectKey)}${scope}`, newIssues: fresh, qualityGate: gateStatus },
    };
  } catch (err) {
    if (o.signal?.aborted) throw err;
    return fail(command, [err instanceof Error ? err.message : String(err)]);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

/** Erros do scanner, mais uma dica quando é o Docker que não está rodando. */
function scannerErrors(text: string, scanner: SonarScanner): string[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /ERROR|error during|Cannot connect|not found|denied/i.test(l))
    .slice(0, MAX_PROBLEMS);
  if (/sonar\.branch\.name/.test(text) && /Developer Edition|branch/i.test(text)) {
    return ["o servidor não aceita análise de branches; desligue a opção nas Configurações ou instale o plugin de branches", ...lines].slice(0, MAX_PROBLEMS);
  }
  if (scanner.mode === "docker" && /docker daemon|dockerDesktopLinuxEngine|Cannot connect to the Docker/i.test(text)) {
    return ["o Docker não está rodando; abra o Docker Desktop", ...lines].slice(0, MAX_PROBLEMS);
  }
  return lines.length ? lines : text.trim().split(/\r?\n/).slice(-MAX_PROBLEMS);
}

/** Para um container do scanner que ficou para trás (cancelado ou sem tempo). */
function removeContainer(docker: string, name: string): void {
  try {
    spawn(docker, ["rm", "-f", name], { stdio: "ignore", windowsHide: true }).on("error", () => {});
  } catch {
    // o melhor que dá para fazer
  }
}

/** Quantos problemas vão para o pedido do agente: os mais graves primeiro. */
export const AGENT_SONAR_ISSUES = 40;
/** Na revisão de uma mudança: no máximo estes, só dos arquivos que mudaram. */
export const AGENT_SONAR_CHANGED = 12;

export interface SonarBriefing {
  /** A seção que entra no pedido do agente. */
  text: string;
  /** Uma linha para o andamento da etapa. */
  line: string;
  issues: number;
}

const RULE_FOR_AGENT =
  "Corrija os que tocam no que você vai mudar nesta tarefa, começando pelos mais graves e sem mudar o comportamento. Se não puder editar arquivos, ou um problema estiver fora da tarefa, liste no fim o que sugere corrigir, onde e por quê.";

/**
 * O que o SonarQube aponta no projeto, para o agente usar: problemas em aberto (do mais grave para o menos) e o
 * quality gate. Nunca derruba a etapa: sem o servidor, sem token ou sem análise, o agente fica sabendo e segue.
 */
export async function sonarBriefing(
  server: SonarServer,
  cwd: string,
  o: { branch?: string; signal?: AbortSignal; /** Só os problemas destes arquivos (os que mudaram), relativos à raiz. */ files?: string[] } = {},
): Promise<SonarBriefing> {
  const unavailable = (why: string): SonarBriefing => ({
    text: `# SonarQube\nNão deu para consultar o SonarQube agora (${why}). Siga a tarefa sem ele.`,
    line: `SonarQube indisponível: ${why}`,
    issues: 0,
  });
  const conn = await checkSonarServer(server, o.signal);
  if (!conn.ok) return unavailable(conn.reason);
  let projectKey: string;
  try {
    projectKey = await sonarProjectKey(cwd);
  } catch (err) {
    return unavailable(err instanceof Error ? err.message : String(err));
  }
  const scope = server.branches && o.branch ? `&branch=${encodeURIComponent(o.branch)}` : "";
  try {
    const found = await api<{ total?: number; issues?: SonarIssue[] }>(
      server,
      `/api/issues/search?components=${encodeURIComponent(projectKey)}&resolved=false&ps=${o.files ? 100 : AGENT_SONAR_ISSUES}&s=SEVERITY&asc=false${scope}`,
      o.signal,
    );
    const gate = await api<{ projectStatus?: { status?: string } }>(server, `/api/qualitygates/project_status?projectKey=${encodeURIComponent(projectKey)}${scope}`, o.signal).catch(() => ({ projectStatus: undefined }));
    const status = gate.projectStatus?.status ?? "NONE";
    const gateText = status === "OK" ? "aprovado" : status === "ERROR" ? "reprovado" : "sem quality gate";
    const issues = found.issues ?? [];
    const total = found.total ?? issues.length;
    if (total === 0) {
      return {
        text: `# SonarQube\nO SonarQube não aponta nenhum problema em aberto no projeto "${projectKey}" (quality gate: ${gateText}).`,
        line: `SonarQube: nenhum problema em aberto (quality gate ${gateText})`,
        issues: 0,
      };
    }
    // Revisão de uma mudança: só o que está nos arquivos dela. O resto do projeto não é desta tarefa e só gastaria tokens.
    if (o.files) {
      const norm = (p: string) => p.replace(/\\/g, "/");
      const changed = new Set(o.files.map(norm));
      const mine = issues.filter((i) => changed.has(norm(i.component?.replace(/^[^:]+:/, "") ?? ""))).slice(0, AGENT_SONAR_CHANGED);
      const line = `SonarQube: ${mine.length ? `${mine.length} problema${mine.length > 1 ? "s" : ""} nos arquivos que mudaram` : "nada nos arquivos que mudaram"} (${total} no projeto, quality gate ${gateText})`;
      return {
        text: mine.length
          ? `# SonarQube\nProblemas em aberto nos arquivos que mudaram (quality gate do projeto: ${gateText}), do mais grave para o menos:\n${mine.map((i) => `- ${formatSonarIssue(i)}`).join("\n")}\n\n${RULE_FOR_AGENT}`
          : `# SonarQube\nO SonarQube não aponta problemas em aberto nos arquivos que mudaram (quality gate do projeto: ${gateText}).`,
        line,
        issues: mine.length,
      };
    }
    const more = total > issues.length ? `\n(e mais ${total - issues.length}; veja em ${server.url}/project/issues?id=${encodeURIComponent(projectKey)})` : "";
    return {
      text: `# SonarQube\nProblemas em aberto no projeto "${projectKey}" (quality gate: ${gateText}), do mais grave para o menos:\n${issues.map((i) => `- ${formatSonarIssue(i)}`).join("\n")}${more}\n\n${RULE_FOR_AGENT}`,
      line: `SonarQube: ${total} problema${total > 1 ? "s" : ""} em aberto (quality gate ${gateText})`,
      issues: total,
    };
  } catch (err) {
    if (o.signal?.aborted) throw err;
    const status = err instanceof SonarApiError ? err.status : undefined;
    // Projeto que nunca foi analisado: o servidor não o conhece ainda.
    if (status === 404) return unavailable(`o projeto "${projectKey}" ainda não foi analisado; escolha "analisar antes" no agente ou rode a verificação SonarQube`);
    return unavailable(err instanceof Error ? err.message : String(err));
  }
}

/** Um ponto de código sensível que o SonarQube pede para revisar (pode ou não ser um problema). */
export interface SonarHotspot {
  key?: string;
  component?: string;
  line?: number;
  message?: string;
  ruleKey?: string;
  securityCategory?: string;
  /** "HIGH", "MEDIUM" ou "LOW". */
  vulnerabilityProbability?: string;
}

export interface SonarSecurity {
  projectKey: string;
  /** A página dos problemas do projeto no servidor. */
  url: string;
  /** "OK", "ERROR" ou "NONE". */
  gate: string;
  /** Só os de segurança (vulnerabilidades), do mais grave para o menos. */
  issues: SonarIssue[];
  hotspots: SonarHotspot[];
}

/**
 * O que o SonarQube aponta de segurança no projeto (vulnerabilidades em aberto e pontos a revisar), sem analisar de
 * novo: para a aba Segurança. Lança com uma explicação curta se o servidor não responde ou o projeto não foi analisado.
 */
export async function sonarSecurity(server: SonarServer, cwd: string, o: { branch?: string; signal?: AbortSignal; limit?: number } = {}): Promise<SonarSecurity> {
  const conn = await checkSonarServer(server, o.signal);
  if (!conn.ok) throw new Error(conn.reason);
  const projectKey = await sonarProjectKey(cwd);
  const scope = server.branches && o.branch ? `&branch=${encodeURIComponent(o.branch)}` : "";
  const ps = Math.min(Math.max(o.limit ?? 100, 1), 500);
  try {
    const found = await api<{ total?: number; issues?: SonarIssue[] }>(
      server,
      `/api/issues/search?components=${encodeURIComponent(projectKey)}&resolved=false&ps=${ps}&s=SEVERITY&asc=false${scope}`,
      o.signal,
    );
    const gate = await api<{ projectStatus?: { status?: string } }>(server, `/api/qualitygates/project_status?projectKey=${encodeURIComponent(projectKey)}${scope}`, o.signal).catch(() => ({ projectStatus: undefined }));
    // Pontos a revisar (security hotspots): servidores antigos ou sem permissão respondem erro, e aí ficam de fora.
    const hot = await api<{ hotspots?: SonarHotspot[] }>(server, `/api/hotspots/search?projectKey=${encodeURIComponent(projectKey)}&status=TO_REVIEW&ps=${ps}${scope}`, o.signal).catch(() => ({ hotspots: [] }));
    const issues = (found.issues ?? []).filter((i) => i.type === "VULNERABILITY" || i.impacts?.some((x) => x.softwareQuality === "SECURITY"));
    return {
      projectKey,
      url: `${server.url.replace(/\/+$/, "")}/project/issues?id=${encodeURIComponent(projectKey)}`,
      gate: gate.projectStatus?.status ?? "NONE",
      issues,
      hotspots: hot.hotspots ?? [],
    };
  } catch (err) {
    if (!o.signal?.aborted && err instanceof SonarApiError && err.status === 404) throw new Error(`o projeto "${projectKey}" ainda não foi analisado no SonarQube`);
    throw err;
  }
}

export interface SonarProjectSummary {
  key: string;
  name: string;
  /** "OK", "ERROR" ou "NONE". */
  gate: string;
  /** Problemas em aberto (null: o servidor não disse). */
  issues: number | null;
  analyzedAt: string | null;
  url: string;
}

/** Os projetos do servidor com a última análise, o quality gate e os problemas em aberto (os mais recentes primeiro). */
export async function sonarProjects(server: SonarServer, o: { signal?: AbortSignal; limit?: number } = {}): Promise<SonarProjectSummary[]> {
  const conn = await checkSonarServer(server, o.signal);
  if (!conn.ok) throw new Error(conn.reason);
  const limit = Math.min(Math.max(o.limit ?? 10, 1), 50);
  type Row = { key?: string; name?: string; analysisDate?: string };
  const list = await api<{ components?: Row[] }>(server, `/api/components/search_projects?ps=${limit}&f=analysisDate&s=analysisDate&asc=false`, o.signal).catch(() =>
    api<{ components?: Row[] }>(server, `/api/components/search?qualifiers=TRK&ps=${limit}`, o.signal),
  );
  const base = server.url.replace(/\/+$/, "");
  const rows = (list.components ?? []).filter((c): c is Row & { key: string } => typeof c.key === "string").slice(0, limit);
  return Promise.all(
    rows.map(async (c) => {
      const key = encodeURIComponent(c.key);
      const [gate, issues] = await Promise.all([
        api<{ projectStatus?: { status?: string } }>(server, `/api/qualitygates/project_status?projectKey=${key}`, o.signal).catch(() => null),
        api<{ total?: number; paging?: { total?: number } }>(server, `/api/issues/search?components=${key}&resolved=false&ps=1`, o.signal).catch(() => null),
      ]);
      const total = issues?.paging?.total ?? issues?.total;
      return {
        key: c.key,
        name: c.name || c.key,
        gate: gate?.projectStatus?.status ?? "NONE",
        issues: typeof total === "number" ? total : null,
        analyzedAt: c.analysisDate ?? null,
        url: `${base}/dashboard?id=${key}`,
      };
    }),
  );
}
