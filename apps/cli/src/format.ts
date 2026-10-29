import type { RunEvent } from "@malha/engine";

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
    case "node.started":
      return `  ○ ${e.nodeId} (visita ${e.visit})`;
    case "node.finished":
      return `  ● ${e.nodeId} · ${(e.durationMs / 1000).toFixed(1)}s${e.costUsd ? ` · ${usd(e.costUsd)}` : ""}\n      ${summarize(e.output)}`;
    case "node.failed":
      return `  ✘ ${e.nodeId}: ${e.error}`;
    case "gate.requested":
      return undefined; // o próprio prompt do gate já aparece no terminal
    case "edge.taken":
      return `    └─ ${e.from} → ${e.to}`;
    case "run.finished": {
      const icon = e.status === "completed" ? "✔" : e.status === "cancelled" ? "■" : "✘";
      const why = e.reason ? ` (${e.reason}${e.message ? `: ${e.message}` : ""})` : "";
      return `${icon} ${e.status}${why} · custo total ${usd(e.costUsd)}`;
    }
  }
}
