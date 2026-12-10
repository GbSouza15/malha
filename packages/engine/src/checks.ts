import { existsSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { CheckItem, CheckKind, CheckNode } from "@malha/graph-schema";
import type { CheckMetrics, CheckResult } from "./types.js";
import { CHECK_LABEL } from "./check-report.js";
import { runCommand } from "./command.js";
import { builtinInfraFindings, findInfraFiles, hasInfra, parseInfraJson } from "./infra.js";
import { scanSecrets } from "./secrets.js";
import { resolveSonarServer, runSonarAnalysis, type SonarServer } from "./sonarqube.js";

// Etapa "Verificação": roda testes, tipos, lint, segurança, infraestrutura, desempenho e testes no ar, lê números da saída
// e compara com uma medição feita antes de a run mexer no projeto.

const MAX_PROBLEMS = 15;
const MAX_LINE = 300;
/** Tamanho máximo da expressão do bench e do trecho final da saída em que ela procura o número. */
export const MAX_METRIC_PATTERN = 200;
const METRIC_TAIL = 16 * 1024;
export const DEFAULT_CHECK_TIMEOUT_MS = 10 * 60 * 1000;

// ── Descobrir o comando ─────────────────────────────────────────────────

function readJson(path: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(readFileSync(path, "utf8"));
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function readText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

/** O script padrão do `npm init` não testa nada: é o mesmo que não ter script. */
const NPM_PLACEHOLDER_TEST = /no test specified/;

/** Comando que o projeto usa para cada verificação; null se não deu para descobrir. */
export function detectCheckCommand(kind: CheckKind, cwd: string): string | null {
  const pkg = readJson(join(cwd, "package.json"));
  if (pkg) {
    const pm = existsSync(join(cwd, "pnpm-lock.yaml"))
      ? "pnpm"
      : existsSync(join(cwd, "yarn.lock"))
        ? "yarn"
        : existsSync(join(cwd, "bun.lockb")) || existsSync(join(cwd, "bun.lock"))
          ? "bun"
          : "npm";
    const scripts = (pkg.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {}) as Record<string, unknown>;
    const has = (name: string) => typeof scripts[name] === "string" && !(name === "test" && NPM_PLACEHOLDER_TEST.test(String(scripts[name])));
    const run = (name: string) => (pm === "npm" ? `npm run ${name}` : `${pm} run ${name}`);
    switch (kind) {
      case "tests":
        if (has("test")) return pm === "npm" ? "npm test" : `${pm} test`;
        break;
      case "types":
        for (const name of ["typecheck", "type-check", "check-types", "tsc"]) if (has(name)) return run(name);
        if (existsSync(join(cwd, "tsconfig.json"))) return pm === "npm" ? "npx tsc --noEmit" : `${pm} exec tsc --noEmit`;
        break;
      case "lint":
        if (has("lint")) return run("lint");
        break;
      case "audit":
        if (pm === "npm" || pm === "pnpm") return `${pm} audit --json`;
        break;
    }
  }

  const pyproject = readText(join(cwd, "pyproject.toml"));
  if (pyproject || existsSync(join(cwd, "requirements.txt")) || existsSync(join(cwd, "setup.py"))) {
    switch (kind) {
      case "tests":
        if (/pytest/.test(pyproject) || existsSync(join(cwd, "pytest.ini")) || existsSync(join(cwd, "tests"))) return "python -m pytest -q";
        break;
      case "types":
        if (/\[tool\.mypy\]/.test(pyproject) || existsSync(join(cwd, "mypy.ini"))) return "python -m mypy .";
        break;
      case "lint":
        if (/\[tool\.ruff/.test(pyproject) || existsSync(join(cwd, "ruff.toml"))) return "ruff check .";
        break;
      case "audit":
        break;
    }
  }

  if (existsSync(join(cwd, "go.mod"))) {
    if (kind === "tests") return "go test ./...";
    if (kind === "types") return "go vet ./...";
  }
  if (existsSync(join(cwd, "Cargo.toml"))) {
    if (kind === "tests") return "cargo test";
    if (kind === "types") return "cargo check";
    if (kind === "lint") return "cargo clippy";
  }
  return null;
}

// ── Ler a saída ─────────────────────────────────────────────────────────

/** Remove as cores do terminal (sequências ANSI). */
export const stripAnsi = (s: string) => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");

const num = (re: RegExp, text: string): number | undefined => {
  const m = re.exec(text);
  return m ? Number(m[1]) : undefined;
};

/** A última linha que casa (resumos de testes ficam no fim da saída). */
const lastLine = (lines: string[], re: RegExp) => lines.findLast((l) => re.test(l));

export function parseMetrics(kind: CheckKind, raw: string): CheckMetrics {
  const text = stripAnsi(raw);
  const lines = text.split(/\r?\n/);
  switch (kind) {
    case "tests": {
      // vitest "Tests  1 failed | 132 passed (133)"; jest "Tests: 1 failed, 5 passed, 6 total";
      // pytest "== 1 failed, 10 passed in 0.5s =="; cargo "test result: ok. 5 passed; 0 failed".
      // node --test: "ℹ pass 3" / "ℹ fail 0" (ou "# pass 3" no formato TAP).
      const nodePass = num(/^[ℹ#] pass (\d+)/m, text);
      if (nodePass !== undefined) return { passed: nodePass, failed: num(/^[ℹ#] fail (\d+)/m, text) ?? 0 };
      const line = lastLine(lines, /^\s*Tests:?\s/) ?? lastLine(lines, /\d+ passed|\d+ failed/);
      if (!line) return {};
      const passed = num(/(\d+) passed/, line);
      const failed = num(/(\d+) failed/, line) ?? (passed !== undefined ? 0 : undefined);
      return { passed, failed };
    }
    case "types": {
      const ts = text.match(/error TS\d+/g)?.length;
      if (ts !== undefined) return { errors: ts };
      const mypy = num(/Found (\d+) errors?/, text);
      if (mypy !== undefined) return { errors: mypy };
      if (/Success: no issues found/.test(text)) return { errors: 0 };
      return {};
    }
    case "lint": {
      // eslint "✖ 12 problems (3 errors, 9 warnings)"; ruff "Found 5 errors."
      const eslint = /(\d+) problems? \((\d+) errors?, (\d+) warnings?\)/.exec(text);
      if (eslint) return { errors: Number(eslint[2]), warnings: Number(eslint[3]) };
      const ruff = num(/Found (\d+) errors?/, text);
      if (ruff !== undefined) return { errors: ruff };
      if (/All checks passed/.test(text)) return { errors: 0 };
      return {};
    }
    case "audit": {
      // npm/pnpm audit --json: metadata.vulnerabilities = { info, low, moderate, high, critical, total? }
      const start = text.indexOf("{");
      if (start < 0) return {};
      try {
        const json = JSON.parse(text.slice(start)) as { metadata?: { vulnerabilities?: Record<string, number> } };
        const v = json.metadata?.vulnerabilities;
        if (!v) return {};
        const total = v.total ?? Object.entries(v).reduce((sum, [k, n]) => (k === "info" ? sum : sum + (Number(n) || 0)), 0);
        return { vulnerabilities: total };
      } catch {
        return {};
      }
    }
    default:
      return {};
  }
}

/** O que mostrar ao agente quando a verificação falha: linhas de erro, senão o fim da saída. */
export function extractProblems(raw: string): string[] {
  const lines = stripAnsi(raw)
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== "");
  const relevant = lines.filter((l) => /error|fail|✗|×|✖|warning|vulnerab|AssertionError|expected/i.test(l));
  const picked = (relevant.length ? relevant : lines.slice(-MAX_PROBLEMS)).slice(0, MAX_PROBLEMS);
  return picked.map((l) => (l.length > MAX_LINE ? `${l.slice(0, MAX_LINE)}…` : l));
}

// ── Rodar ───────────────────────────────────────────────────────────────

export const checkLabel = (item: CheckItem) => item.label?.trim() || CHECK_LABEL[item.kind];

/** Identifica a verificação para comparar antes × depois (a mesma configuração dá a mesma chave). */
export function checkKey(item: CheckItem): string {
  const parts: string[] = [item.kind, item.command?.trim() || "auto"];
    if (item.kind === "bench" && item.metric) parts.push(item.metric);
  if (item.kind === "smoke") parts.push(item.url?.trim() ?? "", item.contains ?? "");
  return parts.join(":");
}

/** Procura um programa no PATH (no Windows, com as extensões de PATHEXT). */
export function findExecutable(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const dirs = (env["PATH"] ?? env["Path"] ?? "").split(delimiter).filter(Boolean);
  const exts = process.platform === "win32" ? (env["PATHEXT"] ?? ".COM;.EXE;.BAT;.CMD").split(";").map((e) => e.toLowerCase()) : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, name + ext);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export interface RunCheckOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Servidor do SonarQube (sem isto: SONAR_HOST_URL/SONAR_TOKEN do ambiente, ou http://localhost:9000). */
  sonar?: SonarServer;
  /** Branch da análise do SonarQube depois das mudanças, quando o servidor aceita branches. */
  sonarBranch?: string;
}

/** CI=1: ferramentas como vitest e jest rodam uma vez em vez de ficar observando arquivos. */
// NoDefaultCurrentDirectoryInExePath: no Windows, o cmd procura o programa primeiro na pasta atual. Sem isto, um
// "npm.cmd" ou "python.bat" deixado na pasta (num PR de outra pessoa, por exemplo) rodaria no lugar do de verdade.
const checkEnv = () => ({ ...process.env, CI: "1", FORCE_COLOR: "0", NO_COLOR: "1", NoDefaultCurrentDirectoryInExePath: "1" });

const capLines = (lines: string[]) => lines.slice(0, MAX_PROBLEMS).map((l) => (l.length > MAX_LINE ? `${l.slice(0, MAX_LINE)}…` : l));

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};


export async function runCheck(item: CheckItem, cwd: string, opts: RunCheckOptions = {}): Promise<CheckResult> {
  const base = { key: checkKey(item), kind: item.kind, label: checkLabel(item) };
  const timeoutMs = opts.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS;
  const started = Date.now();
  const elapsed = () => Date.now() - started;
  const skip = (why: string): CheckResult => ({ ...base, command: null, skipped: why, ok: true, exitCode: null, durationMs: 0, metrics: {}, problems: [] });
  const exec = (command: string) => runCommand(command, { cwd, timeoutMs, signal: opts.signal, env: checkEnv() });
  const timeoutProblem = `passou do tempo limite (${Math.round(timeoutMs / 1000)} s)`;

  switch (item.kind) {
    case "secrets": {
      const findings = await scanSecrets(cwd);
      return {
        ...base,
        command: null,
        ok: findings.length === 0,
        exitCode: null,
        durationMs: elapsed(),
        metrics: { findings: findings.length },
        problems: capLines(findings.map((f) => `${f.file}:${f.line}: ${f.kind} (${f.preview})`)),
      };
    }

    case "sonar":
      return runSonarAnalysis(base, cwd, { server: resolveSonarServer(opts.sonar), find: findExecutable, timeoutMs, signal: opts.signal, branch: opts.sonarBranch });

    case "infra": {
      const files = findInfraFiles(cwd);
      if (!hasInfra(files) && !item.command?.trim()) return skip("sem Dockerfile, compose ou Terraform");
      const tool = item.command?.trim() ? null : findExecutable("trivy") ? "trivy" : findExecutable("checkov") ? "checkov" : null;
      const command =
        item.command?.trim() || (tool === "trivy" ? "trivy config --format json --quiet ." : tool === "checkov" ? "checkov -d . -o json --quiet --compact" : null);
      if (!command) {
        const found = builtinInfraFindings(cwd, files);
        return { ...base, command: null, ok: found.length === 0, exitCode: null, durationMs: elapsed(), metrics: { findings: found.length }, problems: capLines(found) };
      }
      const out = await exec(command);
      const parsed = tool ? parseInfraJson(tool, out.stdout) : null;
      const ok = parsed ? parsed.count === 0 : out.ok;
      const problems = ok ? [] : out.timedOut ? [timeoutProblem] : parsed ? capLines(parsed.items) : extractProblems(`${out.stdout}\n${out.stderr}`);
      return { ...base, command, ok, exitCode: out.exitCode, durationMs: elapsed(), metrics: parsed ? { findings: parsed.count } : {}, problems };
    }

    case "bench": {
      const command = item.command?.trim() ?? "";
      // A expressão vem do pipeline e roda no processo principal: limitar o tamanho dela e o texto em que ela
      // procura reduz o risco de uma expressão catastrófica (ReDoS) travar o app.
      if (item.metric && item.metric.length > MAX_METRIC_PATTERN) {
        return { ...base, command, ok: false, exitCode: null, durationMs: elapsed(), metrics: {}, problems: [`a expressão do bench é longa demais (máximo de ${MAX_METRIC_PATTERN} caracteres)`] };
      }
      let re: RegExp | null = null;
      try {
        re = item.metric ? new RegExp(item.metric) : null;
      } catch {
        return { ...base, command, ok: false, exitCode: null, durationMs: elapsed(), metrics: {}, problems: [`expressão regular inválida no bench: ${item.metric}`] };
      }
      const values: number[] = [];
      for (let i = 0; i < (item.repeat ?? 3); i++) {
        const t0 = performance.now();
        const out = await exec(command);
        const ms = performance.now() - t0;
        const text = stripAnsi(`${out.stdout}\n${out.stderr}`);
        if (!out.ok) {
          return { ...base, command, ok: false, exitCode: out.exitCode, durationMs: elapsed(), metrics: {}, problems: out.timedOut ? [timeoutProblem] : extractProblems(text) };
        }
        if (re) {
          // O número costuma estar no fim da saída: só os últimos 16 KB de cada fluxo entram na busca.
          const m = re.exec(stripAnsi(out.stdout).slice(-METRIC_TAIL)) ?? re.exec(stripAnsi(out.stderr).slice(-METRIC_TAIL));
          const v = Number((m?.[1] ?? m?.[0] ?? "").replace(",", "."));
          if (!m || !Number.isFinite(v)) {
            return { ...base, command, ok: false, exitCode: out.exitCode, durationMs: elapsed(), metrics: {}, problems: [`não encontrei o número na saída com a expressão ${item.metric}`] };
          }
          values.push(v);
        } else values.push(Math.round(ms));
      }
      return {
        ...base,
        command,
        ok: true,
        exitCode: 0,
        durationMs: elapsed(),
        metrics: { value: median(values), unit: re ? "" : "ms" },
        problems: [],
        // Sem expressão o número é o tempo (menor é melhor); com expressão, o usuário diz.
        bench: { lowerIsBetter: item.lowerIsBetter ?? !re, tolerancePct: item.tolerancePct ?? 10 },
      };
    }

    case "smoke": {
      const url = item.url?.trim() ?? "";
      const command = `GET ${url}`;
      const latencies: number[] = [];
      let status = 0;
      let body = "";
      try {
        for (let i = 0; i < (item.repeat ?? 3); i++) {
          const signal = AbortSignal.any([AbortSignal.timeout(15_000), ...(opts.signal ? [opts.signal] : [])]);
          const t0 = performance.now();
          const res = await fetch(url, { signal, redirect: "follow" });
          const text = await res.text();
          latencies.push(Math.round(performance.now() - t0));
          status = res.status;
          if (i === 0) body = text;
        }
      } catch (err) {
        if (opts.signal?.aborted) throw err;
        const why = err instanceof Error ? (err.name === "TimeoutError" ? "não respondeu em 15 s" : err.message) : String(err);
        return { ...base, command, ok: false, exitCode: null, durationMs: elapsed(), metrics: {}, problems: [`${command}: ${why}`] };
      }
      const problems: string[] = [];
      if (status < 200 || status >= 400) problems.push(`${command} respondeu ${status}`);
      if (item.contains && !body.includes(item.contains)) problems.push(`a página não contém "${item.contains}"`);
      return { ...base, command, ok: problems.length === 0, exitCode: null, durationMs: elapsed(), metrics: { status, latencyMs: median(latencies) }, problems };
    }

    default: {
      const command = item.command?.trim() || detectCheckCommand(item.kind, cwd);
      if (!command) return skip("não achei o comando neste projeto");
      const out = await exec(command);
      const text = `${out.stdout}\n${out.stderr}`;
      const metrics = parseMetrics(item.kind, text);
      // `npm audit` sai com erro quando acha vulnerabilidades: o que conta é o número.
      const ok = item.kind === "audit" && metrics.vulnerabilities !== undefined ? metrics.vulnerabilities === 0 : out.ok;
      const problems = ok ? [] : out.timedOut ? [timeoutProblem] : extractProblems(text);
      return { ...base, command, ok, exitCode: out.exitCode, durationMs: elapsed(), metrics, problems };
    }
  }
}

/** Verificações (sem repetição) que precisam de medição de antes, de todas as etapas com `compare`. */
export function baselineItems(nodes: Array<{ type: string } & Partial<Pick<CheckNode, "checks" | "compare">>>): CheckItem[] {
  const seen = new Set<string>();
  const out: CheckItem[] = [];
  for (const n of nodes) {
    if (n.type !== "check" || !n.compare) continue;
    for (const c of n.checks ?? []) {
      const key = checkKey(c);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(c);
    }
  }
  return out;
}
