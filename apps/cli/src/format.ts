import { describeMetrics, type RunEvent } from "@malha/engine";

const usd = (n: number) => `US$ ${n.toFixed(4)}`;

/** Resumo curto de uma saída de nó para o terminal (a saída completa fica no store). */
export function summarize(output: unknown, max = 160): string {
  const text = typeof output === "string" ? output : JSON.stringify(output);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** Uma linha por evento relevante; devolve undefined para eventos que não valem ruído. */
export function formatEvent(e: RunEvent): string | undefined {
  switch (e.type) {
    case "run.started":
      return `▶ run ${e.runId.slice(0, 8)} · grafo "${e.graphId}" · cwd ${e.cwd}`;
    case "run.resumed":
      return `↻ run retomada a partir de "${e.fromNode}"`;
    case "node.started":
      return `  ○ ${e.nodeId} (visita ${e.visit})`;
    case "node.progress":
      return `      ${e.kind === "tool" ? "⚙" : "…"} ${summarize(e.text, 110)}`;
    case "node.finished": {
      const ch = e.changes ? ` · ${e.changes.files.length} arquivo(s) +${e.changes.additions} -${e.changes.deletions}` : "";
      return `  ● ${e.nodeId} · ${(e.durationMs / 1000).toFixed(1)}s${e.costUsd ? ` · ${usd(e.costUsd)}` : ""}${ch}\n      ${summarize(e.output)}`;
    }
    case "node.failed":
      return `  ✘ ${e.nodeId}: ${e.error}`;
    case "gate.requested":
      return undefined; // o próprio prompt do gate já aparece no terminal
    case "edge.taken":
      return `    └─ ${e.from} → ${e.to}`;
    case "baseline.started":
      return `  ◔ medindo o projeto antes das mudanças: ${e.checks.join(", ")}`;
    case "baseline.measured":
      return `  ◕ antes: ${e.results.map((r) => `${r.label} ${r.skipped ? "pulado" : describeMetrics(r) || (r.ok ? "passou" : "falhou")}`).join(" · ")}`;
    case "fork.started":
      return `  ⑂ fork "${e.nodeId}": ${e.branches.map((b) => b.to).join(" ∥ ")}${e.isolated ? " (worktrees isolados)" : ""}`;
    case "branch.ended":
      return `    ⑂ ramo ${e.branchId} terminou sem chegar ao join`;
    case "branch.failed":
      return `    ⑂ ✘ ramo ${e.branchId} falhou (os outros seguem): ${e.message}`;
    case "join.arrived":
      return `    ⑂ ramo ${e.branchId} chegou ao join "${e.nodeId}"`;
    case "join.released":
      return `  ⑂ join "${e.nodeId}" liberado`;
    case "workspace.integrated":
      return `✔ worktree integrado em "${e.into}"${e.commit ? ` (commit ${e.commit.slice(0, 7)})` : ""}`;
    case "workspace.discarded":
      return `■ worktree "${e.branch}" descartado`;
    case "run.finished": {
      const icon = e.status === "completed" ? "✔" : e.status === "cancelled" ? "■" : "✘";
      const why = e.reason ? ` (${e.reason}${e.message ? `: ${e.message}` : ""})` : "";
      return `${icon} ${e.status}${why} · custo total ${usd(e.costUsd)}`;
    }
  }
}
