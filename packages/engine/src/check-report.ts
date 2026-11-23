import type { CheckKind, CheckNode } from "@malha/graph-schema";
import type { CheckMetrics, CheckResult, Comparison } from "./types.js";

// Leitura dos resultados das verificações: comparar antes × depois e resumir. Sem dependências do Node,
// para a interface também usar ("@malha/engine/check-report").

export const CHECK_LABEL: Record<CheckKind, string> = {
  tests: "Testes",
  types: "Tipos",
  lint: "Lint",
  audit: "Dependências",
  secrets: "Segredos",
  sonar: "SonarQube",
  infra: "Infraestrutura",
  bench: "Desempenho",
  smoke: "Teste no ar",
  command: "Comando",
};


/** O número de problemas de cada verificação (o que deve cair, não subir). */
export function problemCount(r: Pick<CheckResult, "kind" | "metrics" | "ok">): number | undefined {
  const m = r.metrics;
  switch (r.kind) {
    case "tests":
      return m.failed;
    case "types":
      return m.errors;
    case "lint":
      return m.errors === undefined ? undefined : m.errors + (m.warnings ?? 0);
    case "audit":
      return m.vulnerabilities;
    case "secrets":
    case "sonar":
    case "infra":
      return m.findings;
    case "bench":
    case "smoke":
    case "command":
      return undefined;
  }
}

/** Compara a mesma verificação antes e depois das mudanças. */
export function compareCheck(before: CheckResult | undefined, after: CheckResult): Comparison {
  if (!before || before.skipped || after.skipped) return "no_baseline";
  if (before.ok && !after.ok) return "worse";
  // Menos testes passando é pior mesmo sem falhas: o agente pode ter apagado testes que falhavam.
  const bp = before.metrics.passed;
  const ap = after.metrics.passed;
  if (after.kind === "tests" && bp !== undefined && ap !== undefined && ap < bp) return "worse";
  const numeric = compareNumbers(before, after);
  if (numeric) return numeric;
  const b = problemCount(before);
  const a = problemCount(after);
  if (b !== undefined && a !== undefined) {
    if (a > b) return "worse";
    if (a < b) return "better";
  }
  if (!before.ok && after.ok) return "better";
  if (after.kind === "tests" && bp !== undefined && ap !== undefined && ap > bp) return "better";
  return "same";
}

/**
 * Desempenho e tempo de resposta: só conta como mudança fora da margem de tolerância (medições variam).
 * Teste no ar: mais lento que 1,5× e pelo menos 200 ms a mais.
 */
function compareNumbers(before: CheckResult, after: CheckResult): Comparison | null {
  if (after.kind === "bench" && after.bench && before.metrics.value !== undefined && after.metrics.value !== undefined) {
    const b = before.metrics.value;
    const a = after.metrics.value;
    const tol = after.bench.tolerancePct / 100;
    const up = a > b * (1 + tol);
    const down = a < b * (1 - tol);
    if (!up && !down) return "same";
    return up === after.bench.lowerIsBetter ? "worse" : "better";
  }
  if (after.kind === "smoke" && before.metrics.latencyMs !== undefined && after.metrics.latencyMs !== undefined) {
    const b = before.metrics.latencyMs;
    const a = after.metrics.latencyMs;
    if (a > b * 1.5 && a - b >= 200) return "worse";
    if (a < b / 1.5 && b - a >= 200) return "better";
    return before.ok === after.ok ? "same" : null;
  }
  return null;
}

// ── Resumo para as arestas e para o agente ──────────────────────────────

/**
 * "124 passando, 0 falhando" etc.; vazio quando a ferramenta não mostrou números. `extras` acrescenta o que só vale
 * para a medição atual (problemas novos e quality gate do SonarQube).
 */
export function describeMetrics(r: CheckResult, extras = true): string {
  const m = r.metrics;
  const parts: string[] = [];
  if (m.passed !== undefined) parts.push(`${m.passed} passando`);
  if (m.failed !== undefined) parts.push(`${m.failed} falhando`);
  if (m.errors !== undefined) parts.push(`${m.errors} ${m.errors === 1 ? "erro" : "erros"}`);
  if (m.warnings !== undefined) parts.push(`${m.warnings} ${m.warnings === 1 ? "aviso" : "avisos"}`);
  if (m.vulnerabilities !== undefined) parts.push(`${m.vulnerabilities} ${m.vulnerabilities === 1 ? "vulnerabilidade" : "vulnerabilidades"}`);
  if (m.findings !== undefined) parts.push(m.findings === 0 ? "nada encontrado" : `${m.findings} ${m.findings === 1 ? "achado" : "achados"}`);
  if (extras && r.sonar?.newIssues) parts.push(`${r.sonar.newIssues} ${r.sonar.newIssues === 1 ? "novo" : "novos"}`);
  if (extras && r.sonar?.qualityGate === "ERROR") parts.push("quality gate reprovado");
  // Só quando a espera foi perceptível: explica por que a verificação demorou mais que a análise
  if (extras && r.queuedMs !== undefined && r.queuedMs >= 1000) parts.push(`esperou ${Math.round(r.queuedMs / 1000)} s na fila do SonarQube`);
  if (m.value !== undefined) parts.push(`${formatNumber(m.value)}${m.unit ? ` ${m.unit}` : ""}`);
  if (m.status !== undefined) parts.push(`HTTP ${m.status}`);
  if (m.latencyMs !== undefined) parts.push(`${Math.round(m.latencyMs)} ms`);
  return parts.join(", ");
}

/** Até 2 casas decimais, sem zeros sobrando. */
const formatNumber = (n: number) => String(Math.round(n * 100) / 100);

const COMPARISON_TEXT: Record<Comparison, string> = {
  better: "melhorou",
  worse: "piorou",
  same: "igual",
  no_baseline: "sem medição de antes",
};

/** Uma linha por verificação, para a janela do nó e o log: "✓ Testes: 124 passando (antes: 120 passando) · melhorou". */
export function checkLine(r: CheckResult, before: CheckResult | undefined): string {
  if (r.skipped) return `– ${r.label}: pulado (${r.skipped})`;
  const now = describeMetrics(r) || (r.ok ? "passou" : "falhou");
  const cmp = compareCheck(before, r);
  const prev = before && !before.skipped ? ` (antes: ${describeMetrics(before, false) || (before.ok ? "passou" : "falhou")})` : "";
  return `${r.ok ? "✓" : "✗"} ${r.label}: ${now}${prev}${cmp === "no_baseline" ? "" : ` · ${COMPARISON_TEXT[cmp]}`}`;
}

export interface CheckOutput {
  /** Resultado que as arestas usam: com failOn "worse", passa se nada piorou. */
  passou: boolean;
  piorou: boolean;
  melhorou: boolean;
  resumo: string;
  /** O que corrigir, por verificação. Vai para o próximo agente na saída deste nó. */
  problemas: string[];
  verificacoes: Array<{
    nome: string;
    comando: string | null;
    ok: boolean;
    comparacao: Comparison;
    depois: CheckMetrics;
    antes?: CheckMetrics;
    pulado?: string;
  }>;
}

export function summarizeChecks(
  node: Pick<CheckNode, "failOn" | "compare">,
  results: CheckResult[],
  baseline: (key: string) => CheckResult | undefined,
): CheckOutput {
  const rows = results.map((r) => {
    const before = node.compare ? baseline(r.key) : undefined;
    return { r, before, cmp: compareCheck(before, r) };
  });
  const piorou = rows.some((x) => x.cmp === "worse");
  const melhorou = !piorou && rows.some((x) => x.cmp === "better");
  const allOk = rows.every((x) => x.r.ok);
  // Sem medição de antes, "só se piorar" não tem com o que comparar: vale "tudo passou".
  const compared = rows.some((x) => x.cmp !== "no_baseline");
  const passou = node.failOn === "worse" && compared ? !piorou && rows.every((x) => x.r.ok || x.cmp !== "no_baseline") : allOk;

  const problemas = rows.flatMap(({ r, cmp }) => {
    if (r.ok && cmp !== "worse") return [];
    const head = cmp === "worse" && r.ok ? [`[${r.label}] piorou em relação a antes: ${describeMetrics(r)}`] : [];
    return [...head, ...r.problems.map((p) => `[${r.label}] ${p}`)];
  });

  return {
    passou,
    piorou,
    melhorou,
    resumo: rows.map(({ r, before }) => checkLine(r, node.compare ? before : undefined)).join("\n"),
    problemas,
    verificacoes: rows.map(({ r, before, cmp }) => ({
      nome: r.label,
      comando: r.command,
      ok: r.ok,
      comparacao: cmp,
      depois: r.metrics,
      ...(before && !before.skipped ? { antes: before.metrics } : {}),
      ...(r.skipped ? { pulado: r.skipped } : {}),
    })),
  };
}

