import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { argvSpawnSpec, killTree } from "@malha/engine";
import type { EditorPack, EditorState } from "../shared/api";
import { findOnPath } from "./models";

// O editor da aba Editor: o VS Code de código aberto (VSCodium, licença MIT) no modo servidor, rodando só neste
// computador (127.0.0.1, com uma chave de acesso nova a cada vez). Ele não vem no instalador: na primeira vez que
// você abre a aba, o Malha baixa a versão fixada abaixo do GitHub do VSCodium e confere o SHA-256 antes de abrir.
// As extensões vêm do Open VSX (a loja aberta, que o VSCodium já usa) e ficam numa pasta só do Malha.

export const EDITOR_VERSION = "1.143.17232";
const EDITOR_SHA256 = "391348e8fcecce9a6a14907d9663d5d0a67726abb2a001a71aaabe2616613489";
const EDITOR_BYTES = 95_599_178;
const EDITOR_URL = `https://github.com/VSCodium/vscodium/releases/download/${EDITOR_VERSION}/vscodium-reh-web-win32-x64-${EDITOR_VERSION}.tar.gz`;
const START_TIMEOUT_MS = 60_000;
const INSTALL_TIMEOUT_MS = 5 * 60_000;

// ── Pacotes sugeridos pela pasta ──────────────────────────────────────

interface PackDef {
  id: EditorPack["id"];
  name: string;
  extensions: Array<{ id: string; name: string }>;
}

const PACKS: Record<EditorPack["id"], PackDef> = {
  dotnet: {
    id: "dotnet",
    name: ".NET",
    extensions: [
      { id: "muhammad-sammy.csharp", name: "C# (servidor de linguagem livre)" },
      { id: "EditorConfig.EditorConfig", name: "EditorConfig" },
    ],
  },
  js: {
    id: "js",
    name: "JS/TS",
    extensions: [
      { id: "dbaeumer.vscode-eslint", name: "ESLint" },
      { id: "esbenp.prettier-vscode", name: "Prettier" },
    ],
  },
  python: {
    id: "python",
    name: "Python",
    extensions: [
      { id: "ms-python.python", name: "Python" },
      { id: "charliermarsh.ruff", name: "Ruff" },
    ],
  },
};

const TAILWIND = { id: "bradlc.vscode-tailwindcss", name: "Tailwind CSS IntelliSense" };
const SKIP_DIRS = new Set(["node_modules", ".git", "bin", "obj", "dist", "build", "out", ".venv", "venv", "target"]);

/** O que a pasta tem, para sugerir pacotes: os arquivos da raiz e de um nível abaixo, e os package.json lidos. */
export interface FolderScan {
  files: string[];
  packages: Array<{ path: string; json: unknown }>;
}

const depsOf = (json: unknown): string[] => {
  if (!json || typeof json !== "object") return [];
  const j = json as Record<string, unknown>;
  return ["dependencies", "devDependencies"].flatMap((k) => (j[k] && typeof j[k] === "object" ? Object.keys(j[k] as object) : []));
};

/** Os pacotes que fazem sentido para a pasta (sem dizer se estão instalados). */
export function detectPacks(scan: FolderScan): Array<{ def: PackDef; reason: string }> {
  const out: Array<{ def: PackDef; reason: string }> = [];
  const base = (p: string) => p.split(/[\\/]/).pop() ?? p;
  const dotnet = scan.files.find((f) => /\.(sln|slnx|csproj|fsproj|vbproj)$/i.test(f));
  if (dotnet) out.push({ def: PACKS.dotnet, reason: `achei ${base(dotnet)}` });
  if (scan.packages.length) {
    const deps = new Set(scan.packages.flatMap((p) => depsOf(p.json)));
    const extra = [...deps].some((d) => d === "tailwindcss" || d.startsWith("@tailwindcss/")) ? [TAILWIND] : [];
    const react = deps.has("react") ? " com React" : "";
    out.push({ def: { ...PACKS.js, extensions: [...PACKS.js.extensions, ...extra] }, reason: `achei ${scan.packages[0]!.path}${react}` });
  }
  const py = scan.files.find((f) => /(^|[\\/])(pyproject\.toml|requirements\.txt|setup\.py|Pipfile)$/i.test(f));
  if (py) out.push({ def: PACKS.python, reason: `achei ${py}` });
  return out;
}

/** Lê a raiz e um nível abaixo (sem node_modules, bin, obj…), com no máximo alguns package.json. */
export async function scanFolder(dir: string): Promise<FolderScan> {
  const files: string[] = [];
  const packages: FolderScan["packages"] = [];
  const top = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const subdirs: string[] = [];
  for (const e of top) {
    if (e.isFile()) files.push(e.name);
    else if (e.isDirectory() && !e.name.startsWith(".") && !SKIP_DIRS.has(e.name)) subdirs.push(e.name);
  }
  for (const d of subdirs.slice(0, 40)) {
    const inner = await readdir(join(dir, d), { withFileTypes: true }).catch(() => []);
    for (const e of inner) if (e.isFile()) files.push(`${d}/${e.name}`);
  }
  for (const f of files.filter((f) => /(^|\/)package\.json$/.test(f)).slice(0, 6)) {
    try {
      const text = await readFile(join(dir, f), "utf8");
      if (text.length < 512_000) packages.push({ path: f, json: JSON.parse(text) });
    } catch {
      // package.json quebrado: só não conta
    }
  }
  return { files, packages };
}

// ── O endereço do editor ──────────────────────────────────────────────

/** A pasta no formato que o VS Code web espera no `?folder=` (caminho de URI: /C:/pasta). */
export function folderParam(path: string): string {
  const p = resolve(path).replace(/\\/g, "/");
  return p.startsWith("/") ? p : `/${p}`;
}

export function editorUrl(port: number, token: string, folder: string): string {
  return `http://127.0.0.1:${port}/?tkn=${encodeURIComponent(token)}&folder=${encodeURIComponent(folderParam(folder))}`;
}

/** O endereço é do editor que está rodando agora (mesma origem)? */
export function isEditorOrigin(url: string, port: number | null): boolean {
  if (!port) return false;
  try {
    const u = new URL(url);
    return u.protocol === "http:" && u.hostname === "127.0.0.1" && u.port === String(port);
  } catch {
    return false;
  }
}

// ── O servidor ────────────────────────────────────────────────────────

type Fetch = typeof fetch;

async function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createServer();
    s.once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as AddressInfo).port;
      s.close(() => ok(port));
    });
  });
}

/** O sistema tem o tar (Windows 10 em diante). */
function tarExe(): string {
  const sys = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "tar.exe");
  return existsSync(sys) ? sys : "tar";
}

function runQuiet(cmd: string, args: string[], opts: { cwd?: string; timeoutMs: number; env?: NodeJS.ProcessEnv }): Promise<{ code: number | null; out: string }> {
  return new Promise((done) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    const cap = (d: Buffer) => (out = (out + d.toString()).slice(-16_000));
    child.stdout.on("data", cap);
    child.stderr.on("data", cap);
    const timer = setTimeout(() => killTree(child), opts.timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      done({ code: -1, out: e.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, out });
    });
  });
}

/** O ambiente do editor: o do usuário, sem as variáveis do próprio Electron. */
function editorEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^ELECTRON_|^NODE_OPTIONS$|^VSCODE_/i.test(k)) env[k] = v;
  return env;
}

/**
 * Um defeito do VS Code no Windows: o servidor põe a pasta das extensões, com "\", num filtro da vigia de arquivos
 * que não aceita isso, e a vigia inteira não abre (o editor não mostra o que os agentes mudam dentro das subpastas).
 * Conferido a cada abertura, porque quem já baixou o editor tem o arquivo com o defeito. A versão é fixa e a linha
 * aparece uma vez; se uma versão nova mudar isso, nada é trocado.
 */
export async function fixWatcher(serverDir: string): Promise<boolean> {
  const bad = '.extensionsPath,"**")';
  const file = join(serverDir, "out", "server-main.js");
  const js = await readFile(file, "utf8");
  if (!js.includes(bad)) return false;
  // Grava ao lado e troca: se o Malha fechar no meio, o editor não fica com um arquivo pela metade.
  const next = `${file}.novo`;
  await writeFile(next, js.replaceAll(bad, () => '.extensionsPath.replace(/\\\\/g,"/"),"**")'));
  await rename(next, file);
  return true;
}

export class EditorServer {
  private child: ChildProcess | null = null;
  private port: number | null = null;
  private token = "";
  private starting: Promise<void> | null = null;
  private installing: Promise<void> | null = null;
  private progress: { received: number; total: number } | null = null;
  private error: string | null = null;
  private abort: AbortController | null = null;

  constructor(
    private readonly root: string,
    private readonly emit: (s: EditorState) => void = () => undefined,
    private readonly fetchFn: Fetch = fetch,
  ) {}

  private get home(): string {
    return join(this.root, EDITOR_VERSION);
  }
  private get extensionsDir(): string {
    return join(this.root, "extensions");
  }
  private get dataDir(): string {
    return join(this.root, "data");
  }
  /** O editor que está rodando (pid, porta e chave): se o Malha travar, a próxima abertura fecha o que sobrou. */
  private get runFile(): string {
    return join(this.root, "rodando.json");
  }

  /** Fecha o editor que ficou de uma vez em que o Malha fechou sem avisar. Só mata se o processo ainda for ele:
   *  responde na porta anotada com a chave anotada (um pid reaproveitado por outro programa não passa nisso). */
  private async closeLeftover(): Promise<void> {
    let old: { pid?: unknown; port?: unknown; token?: unknown };
    try {
      old = JSON.parse(await readFile(this.runFile, "utf8")) as typeof old;
    } catch {
      return;
    }
    await rm(this.runFile, { force: true }).catch(() => undefined);
    const { pid, port, token } = old;
    if (typeof pid !== "number" || typeof port !== "number" || typeof token !== "string" || !/^[0-9a-f]{48}$/.test(token)) return;
    // Com a chave certa o editor responde 302 (grava o cookie e tira a chave do endereço); sem ela, 403.
    const res = await this.fetchFn(`http://127.0.0.1:${port}/?tkn=${token}`, { redirect: "manual", signal: AbortSignal.timeout(2000) }).catch(() => null);
    if (res?.status !== 302) return;
    // A árvore toda: o servidor abre processos filhos (extensões, terminais) que ficariam rodando sozinhos.
    if (process.platform === "win32") {
      const done = await new Promise<boolean>((ok) => execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, (err) => ok(!err)));
      if (done) return;
    }
    try {
      process.kill(pid);
    } catch {
      // já tinha fechado
    }
  }

  /** Onde ficou o server-main.js (o pacote pode vir com ou sem uma pasta por fora). */
  private async serverDir(): Promise<string | null> {
    if (existsSync(join(this.home, "out", "server-main.js"))) return this.home;
    const inner = await readdir(this.home, { withFileTypes: true }).catch(() => []);
    for (const e of inner) if (e.isDirectory() && existsSync(join(this.home, e.name, "out", "server-main.js"))) return join(this.home, e.name);
    return null;
  }

  state(): EditorState {
    return {
      version: EDITOR_VERSION,
      sizeBytes: EDITOR_BYTES,
      installed: existsSync(this.home),
      downloading: this.progress,
      running: this.port !== null && this.child !== null,
      error: this.error,
    };
  }

  private push(): void {
    this.emit(this.state());
  }

  /** Baixa, confere e desempacota a versão fixada. Só uma vez; chamadas ao mesmo tempo esperam a mesma. */
  install(): Promise<void> {
    if (existsSync(this.home)) return Promise.resolve();
    this.installing ??= this.doInstall().finally(() => {
      this.installing = null;
      this.progress = null;
      this.abort = null;
      this.push();
    });
    return this.installing;
  }

  cancelInstall(): void {
    this.abort?.abort();
  }

  private async doInstall(): Promise<void> {
    this.error = null;
    await mkdir(this.root, { recursive: true });
    const file = join(this.root, `download-${EDITOR_VERSION}.tar.gz`);
    const staging = join(this.root, `${EDITOR_VERSION}.parcial`);
    await rm(staging, { recursive: true, force: true });
    this.abort = new AbortController();
    this.progress = { received: 0, total: EDITOR_BYTES };
    this.push();
    try {
      const res = await this.fetchFn(EDITOR_URL, { signal: this.abort.signal, redirect: "follow" });
      if (!res.ok || !res.body) throw new Error(`o GitHub respondeu ${res.status}`);
      const hash = createHash("sha256");
      const out = createWriteStream(file);
      let received = 0;
      let last = 0;
      const reader = res.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          received += value.byteLength;
          if (received > EDITOR_BYTES * 1.1) throw new Error("o arquivo veio maior do que o esperado");
          hash.update(value);
          if (!out.write(value)) await new Promise<void>((ok) => out.once("drain", ok));
          if (received - last > 1_000_000) {
            last = received;
            this.progress = { received, total: EDITOR_BYTES };
            this.push();
          }
        }
      } finally {
        await new Promise<void>((ok) => out.end(ok));
      }
      const digest = hash.digest("hex");
      if (digest !== EDITOR_SHA256) throw new Error("o arquivo baixado não confere (SHA-256 diferente): não vou abrir");
      await mkdir(staging, { recursive: true });
      const tar = await runQuiet(tarExe(), ["-xzf", file, "-C", staging], { timeoutMs: INSTALL_TIMEOUT_MS });
      if (tar.code !== 0) throw new Error(`não deu para desempacotar: ${tar.out.trim().slice(0, 300)}`);
      await rename(staging, this.home);
    } catch (err) {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      this.error = this.abort?.signal.aborted ? "download cancelado" : err instanceof Error ? err.message : String(err);
      throw new Error(this.error);
    } finally {
      await rm(file, { force: true }).catch(() => undefined);
    }
  }

  /** Sobe o servidor (uma vez) e devolve o endereço da pasta pedida. */
  async open(folder: string): Promise<string> {
    const info = await stat(folder).catch(() => null);
    if (!info?.isDirectory()) throw new Error("a pasta da sessão não existe mais");
    await this.install();
    if (!this.child || this.port === null) {
      this.starting ??= this.start().finally(() => (this.starting = null));
      await this.starting;
    }
    return editorUrl(this.port!, this.token, folder);
  }

  get currentPort(): number | null {
    return this.port;
  }

  private async start(): Promise<void> {
    const dir = await this.serverDir();
    if (!dir) throw new Error("o editor baixado está incompleto: apague a pasta do editor e abra de novo");
    const node = join(dir, "node.exe");
    if (!existsSync(node)) throw new Error("o editor baixado não tem o node.exe");
    await mkdir(this.extensionsDir, { recursive: true });
    await mkdir(this.dataDir, { recursive: true });
    await this.closeLeftover();
    // Sem a correção o editor ainda abre: só não mostra as mudanças nas subpastas.
    await fixWatcher(dir).catch(() => false);
    const port = await freePort();
    const token = randomBytes(24).toString("hex");
    const child = spawn(
      node,
      [
        join(dir, "out", "server-main.js"),
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--connection-token",
        token,
        "--accept-server-license-terms",
        // A pasta é a da sessão, onde o time já trabalha: sem o "modo restrito", que desligaria as extensões
        // (e pediria confiança de novo a cada sessão, porque cada uma é uma cópia diferente).
        "--disable-workspace-trust",
        "--server-data-dir",
        this.dataDir,
        "--extensions-dir",
        this.extensionsDir,
      ],
      { cwd: dir, env: editorEnv(), windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    this.error = null;
    await new Promise<void>((ok, fail) => {
      let log = "";
      const timer = setTimeout(() => fail(new Error(`o editor não respondeu em ${START_TIMEOUT_MS / 1000} s: ${log.trim().slice(-300)}`)), START_TIMEOUT_MS);
      const onData = (d: Buffer) => {
        log = (log + d.toString()).slice(-4000);
        if (/listening on|available at/i.test(log)) {
          clearTimeout(timer);
          ok();
        }
      };
      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);
      child.once("error", (e) => {
        clearTimeout(timer);
        fail(e);
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        fail(new Error(`o editor fechou ao abrir (código ${code}): ${log.trim().slice(-300)}`));
      });
    }).catch((err: unknown) => {
      killTree(child);
      this.error = err instanceof Error ? err.message : String(err);
      this.push();
      throw err;
    });
    this.child = child;
    this.port = port;
    this.token = token;
    await writeFile(this.runFile, JSON.stringify({ pid: child.pid, port, token })).catch(() => undefined);
    child.once("exit", () => {
      if (this.child !== child) return;
      this.child = null;
      this.port = null;
      void rm(this.runFile, { force: true }).catch(() => undefined);
      this.push();
    });
    this.push();
  }

  /** As extensões instaladas (ids em minúsculas). */
  async installedExtensions(): Promise<Set<string>> {
    const ids = new Set<string>();
    try {
      const list = JSON.parse(await readFile(join(this.extensionsDir, "extensions.json"), "utf8")) as Array<{ identifier?: { id?: unknown } }>;
      for (const e of list) if (typeof e.identifier?.id === "string") ids.add(e.identifier.id.toLowerCase());
    } catch {
      for (const e of await readdir(this.extensionsDir).catch(() => [])) {
        const m = /^(.+?\..+?)-\d/.exec(e);
        if (m) ids.add(m[1]!.toLowerCase());
      }
    }
    return ids;
  }

  async packs(folder: string): Promise<EditorPack[]> {
    const found = detectPacks(await scanFolder(folder));
    const have = await this.installedExtensions();
    return found.map(({ def, reason }) => ({
      id: def.id,
      name: def.name,
      reason,
      extensions: def.extensions.map((x) => ({ ...x, installed: have.has(x.id.toLowerCase()) })),
    }));
  }

  /** Instala as extensões do pacote pelo próprio servidor (vêm do Open VSX). */
  async installPack(id: unknown, folder: string): Promise<EditorPack[]> {
    const pack = (await this.packs(folder)).find((p) => p.id === id);
    if (!pack) throw new Error("pacote desconhecido para esta pasta");
    await this.install();
    const dir = await this.serverDir();
    if (!dir) throw new Error("o editor baixado está incompleto");
    const missing = pack.extensions.filter((x) => !x.installed);
    for (const x of missing) {
      const r = await runQuiet(
        join(dir, "node.exe"),
        [join(dir, "out", "server-main.js"), "--install-extension", x.id, "--extensions-dir", this.extensionsDir, "--server-data-dir", this.dataDir, "--accept-server-license-terms"],
        { cwd: dir, timeoutMs: INSTALL_TIMEOUT_MS, env: editorEnv() },
      );
      if (r.code !== 0) throw new Error(`não deu para instalar ${x.name}: ${r.out.trim().slice(-300)}`);
    }
    return this.packs(folder);
  }

  stop(): void {
    this.abort?.abort();
    if (this.child) killTree(this.child);
    this.child = null;
    this.port = null;
    void rm(this.runFile, { force: true }).catch(() => undefined);
  }
}

// ── Abrir no VS Code instalado ────────────────────────────────────────

/** O VS Code (ou VSCodium) instalado neste computador, se houver. */
export function findInstalledCode(env: NodeJS.ProcessEnv = process.env): string | null {
  const local = env["LOCALAPPDATA"];
  const candidates = [
    local && join(local, "Programs", "Microsoft VS Code", "Code.exe"),
    env["ProgramFiles"] && join(env["ProgramFiles"], "Microsoft VS Code", "Code.exe"),
    local && join(local, "Programs", "VSCodium", "VSCodium.exe"),
    env["ProgramFiles"] && join(env["ProgramFiles"], "VSCodium", "VSCodium.exe"),
  ];
  for (const c of candidates) if (c && existsSync(c)) return c;
  return findOnPath("code", env) ?? findOnPath("codium", env) ?? null;
}

export async function openInInstalledCode(folder: string): Promise<void> {
  const info = await stat(folder).catch(() => null);
  if (!info?.isDirectory()) throw new Error("a pasta da sessão não existe mais");
  const exe = findInstalledCode();
  if (!exe) throw new Error("não achei o VS Code instalado neste computador");
  const spec = argvSpawnSpec(exe, [resolve(folder)]);
  const child = spawn(spec.command, spec.args, { detached: true, stdio: "ignore", windowsHide: false, windowsVerbatimArguments: spec.verbatim, env: editorEnv() });
  child.on("error", () => undefined);
  child.unref();
}
