import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import { compareCheck, summarizeChecks, type CheckOutput } from "./check-report.js";
import { detectCheckCommand, extractProblems, parseMetrics } from "./checks.js";
import { runGraph } from "./executor.js";
import { reconstructRunState } from "./replay.js";
import type { AgentRunner, CheckResult, RunEvent } from "./types.js";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "malha-check-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const result = (p: Partial<CheckResult>): CheckResult => ({
  key: "tests:auto",
  kind: "tests",
  label: "Testes",
  command: "npm test",
  ok: true,
  exitCode: 0,
  durationMs: 1,
  metrics: {},
  problems: [],
  ...p,
});

describe("detectCheckCommand", () => {
  it("usa os scripts do package.json e o gerenciador do lockfile", () => {
    const d = tmp();
    writeFileSync(join(d, "package.json"), JSON.stringify({ scripts: { test: "vitest", lint: "eslint .", typecheck: "tsc" } }));
    writeFileSync(join(d, "pnpm-lock.yaml"), "");
    expect(detectCheckCommand("tests", d)).toBe("pnpm test");
    expect(detectCheckCommand("lint", d)).toBe("pnpm run lint");
    expect(detectCheckCommand("types", d)).toBe("pnpm run typecheck");
    expect(detectCheckCommand("audit", d)).toBe("pnpm audit --json");
  });

  it("ignora o script de teste padrão do npm init e cai no tsc quando há tsconfig", () => {
    const d = tmp();
    writeFileSync(join(d, "package.json"), JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }));
    writeFileSync(join(d, "tsconfig.json"), "{}");
    expect(detectCheckCommand("tests", d)).toBeNull();
    expect(detectCheckCommand("types", d)).toBe("npx tsc --noEmit");
  });

  it("reconhece Python, Go e Rust", () => {
    const py = tmp();
    writeFileSync(join(py, "pyproject.toml"), "[tool.pytest.ini_options]\n[tool.ruff]\n");
    expect(detectCheckCommand("tests", py)).toBe("python -m pytest -q");
    expect(detectCheckCommand("lint", py)).toBe("ruff check .");
    const go = tmp();
    writeFileSync(join(go, "go.mod"), "module x");
    expect(detectCheckCommand("tests", go)).toBe("go test ./...");
    const rs = tmp();
    writeFileSync(join(rs, "Cargo.toml"), "");
    expect(detectCheckCommand("lint", rs)).toBe("cargo clippy");
    expect(detectCheckCommand("tests", tmp())).toBeNull();
  });
});

describe("parseMetrics", () => {
  it("lê o resumo de testes do vitest, jest, pytest e cargo", () => {
    expect(parseMetrics("tests", " Test Files  1 failed | 14 passed (15)\n      Tests  2 failed | 131 passed (133)\n")).toEqual({ passed: 131, failed: 2 });
    expect(parseMetrics("tests", "Tests:       1 failed, 5 passed, 6 total")).toEqual({ passed: 5, failed: 1 });
    expect(parseMetrics("tests", "==== 10 passed in 0.52s ====")).toEqual({ passed: 10, failed: 0 });
    expect(parseMetrics("tests", "test result: ok. 5 passed; 0 failed; 0 ignored")).toEqual({ passed: 5, failed: 0 });
    expect(parseMetrics("tests", "ℹ tests 4\nℹ suites 0\nℹ pass 3\nℹ fail 1\nℹ cancelled 0")).toEqual({ passed: 3, failed: 1 });
    expect(parseMetrics("tests", "\u001b[32m      Tests  \u001b[1m3 passed\u001b[22m (3)\u001b[39m")).toEqual({ passed: 3, failed: 0 });
  });

  it("conta erros de tipo, lint e vulnerabilidades", () => {
    expect(parseMetrics("types", "a.ts(1,1): error TS2322: x\nb.ts(2,2): error TS2304: y")).toEqual({ errors: 2 });
    expect(parseMetrics("types", "Found 3 errors in 2 files")).toEqual({ errors: 3 });
    expect(parseMetrics("lint", "✖ 12 problems (3 errors, 9 warnings)")).toEqual({ errors: 3, warnings: 9 });
    expect(parseMetrics("lint", "Found 5 errors.")).toEqual({ errors: 5 });
    const audit = JSON.stringify({ metadata: { vulnerabilities: { info: 0, low: 1, moderate: 0, high: 2, critical: 0, total: 3 } } });
    expect(parseMetrics("audit", audit)).toEqual({ vulnerabilities: 3 });
    expect(parseMetrics("lint", "tudo certo")).toEqual({});
  });
});

describe("extractProblems", () => {
  it("pega as linhas de erro; sem elas, o fim da saída", () => {
    expect(extractProblems("ok\nFAIL src/a.test.ts > soma\nAssertionError: expected 3\nfim")).toEqual(["FAIL src/a.test.ts > soma", "AssertionError: expected 3"]);
    expect(extractProblems("linha 1\nlinha 2")).toEqual(["linha 1", "linha 2"]);
  });
});

describe("compareCheck", () => {
  it("menos falhas é melhor, mais é pior", () => {
    const before = result({ ok: false, metrics: { passed: 10, failed: 2 } });
    expect(compareCheck(before, result({ metrics: { passed: 12, failed: 0 } }))).toBe("better");
    expect(compareCheck(before, result({ ok: false, metrics: { passed: 9, failed: 3 } }))).toBe("worse");
    expect(compareCheck(before, result({ ok: false, metrics: { passed: 10, failed: 2 } }))).toBe("same");
  });

  it("menos testes passando é pior, mesmo sem falhas (testes apagados)", () => {
    expect(compareCheck(result({ metrics: { passed: 10, failed: 0 } }), result({ metrics: { passed: 8, failed: 0 } }))).toBe("worse");
  });

  it("passar a falhar é pior; sem medição de antes não compara", () => {
    expect(compareCheck(result({}), result({ ok: false }))).toBe("worse");
    expect(compareCheck(undefined, result({}))).toBe("no_baseline");
  });
});

describe("summarizeChecks", () => {
  it("com 'só se piorar', uma falha que já existia não reprova", () => {
    const before = result({ ok: false, metrics: { failed: 1, passed: 5 }, problems: ["FAIL velho"] });
    const after = result({ ok: false, metrics: { failed: 1, passed: 6 }, problems: ["FAIL velho"] });
    const out = summarizeChecks({ failOn: "worse", compare: true }, [after], () => before);
    expect(out).toMatchObject({ passou: true, piorou: false, melhorou: true });
    expect(out.problemas).toEqual(["[Testes] FAIL velho"]);
    expect(summarizeChecks({ failOn: "fail", compare: true }, [after], () => before).passou).toBe(false);
  });

  it("piorar reprova e explica o porquê, mesmo com o comando passando", () => {
    const before = result({ kind: "lint", label: "Lint", metrics: { errors: 0, warnings: 0 } });
    const after = result({ kind: "lint", label: "Lint", metrics: { errors: 0, warnings: 2 } });
    const out = summarizeChecks({ failOn: "worse", compare: true }, [after], () => before);
    expect(out).toMatchObject({ passou: false, piorou: true });
    expect(out.problemas[0]).toContain("piorou");
    expect(out.verificacoes[0]).toMatchObject({ comparacao: "worse", antes: { warnings: 0 }, depois: { warnings: 2 } });
  });

  it("sem medição de antes, passa só se tudo passou", () => {
    const out = summarizeChecks({ failOn: "worse", compare: false }, [result({ ok: false, problems: ["x"] })], () => undefined);
    expect(out.passou).toBe(false);
  });
});

// ── Na run ──────────────────────────────────────────────────────────────

/** O "agente" só cria o arquivo `quebrado`, que a verificação usa para falhar. */
const breaker = (dir: string): AgentRunner => ({
  async run(req) {
    if (req.node.id === "dev") writeFileSync(join(dir, "quebrado"), "1");
    return { output: { text: "feito" }, text: "feito", costUsd: 0 };
  },
});

const checkGraph = (failOn: "worse" | "fail" = "worse") =>
  parseGraph({
    version: 1,
    id: "g",
    name: "g",
    entry: "dev",
    nodes: [
      { id: "dev", type: "agent", role: "dev", systemPrompt: "" },
      {
        id: "verificar",
        type: "check",
        failOn,
        checks: [{ kind: "command", label: "Sanidade", command: `node -e "process.exit(require('fs').existsSync('quebrado') ? 1 : 0)"` }],
      },
      { id: "ok", type: "end" },
      { id: "ruim", type: "end", outcome: "failure" },
    ],
    edges: [
      { id: "a", from: "dev", to: "verificar" },
      { id: "b", from: "verificar", to: "ok", condition: { path: "passou", equals: true } },
      { id: "c", from: "verificar", to: "ruim", condition: { path: "passou", equals: false } },
    ],
  });

describe("etapa de verificação na run", () => {
  it("mede antes de começar, compara depois e reprova quando piora", async () => {
    const dir = tmp();
    mkdirSync(join(dir, "src"));
    const events: RunEvent[] = [];
    const res = await runGraph({ graph: checkGraph(), task: "t", cwd: dir, runner: breaker(dir), sink: { emit: (e) => void events.push(e) } });

    const types = events.map((e) => e.type);
    expect(types.indexOf("baseline.measured")).toBeLessThan(types.indexOf("node.started"));
    const out = res.outputs.verificar as CheckOutput;
    expect(out).toMatchObject({ passou: false, piorou: true });
    expect(out.verificacoes[0]).toMatchObject({ nome: "Sanidade", ok: false, comparacao: "worse" });
    expect(res.status).toBe("failed");
    const line = events.find((e) => e.type === "node.progress" && e.nodeId === "verificar");
    expect(line).toMatchObject({ text: expect.stringMatching(/^✗ Sanidade: falhou \(antes: passou\) · piorou$/) });
  });

  it("a medição de antes volta com a run retomada", async () => {
    const dir = tmp();
    const events: RunEvent[] = [];
    await runGraph({ graph: checkGraph(), task: "t", cwd: dir, runner: breaker(dir), sink: { emit: (e) => void events.push(e) } });
    // Corta a run logo depois do agente, como se o app tivesse fechado.
    const cut = events.slice(0, events.findIndex((e) => e.type === "edge.taken") + 1);
    const check = reconstructRunState(checkGraph(), cut);
    expect(check.ok && check.state.baseline?.[0]).toMatchObject({ label: "Sanidade", ok: true });
  });
});
