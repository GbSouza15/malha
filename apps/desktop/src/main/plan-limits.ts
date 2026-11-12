import type { Graph } from "@malha/graph-schema";
import type { PlanLimits } from "../shared/api";

/**
 * Confere se o pipeline cabe no plano. Devolve a explicação do primeiro limite estourado, ou null.
 * `limits` null = app local sem servidor: sem limites. Editar nunca é bloqueado; o que o plano limita é executar.
 */
export function checkPlanLimits(graph: Graph, limits: PlanLimits | null, planName: string): string | null {
  if (!limits) return null;

  if (graph.nodes.length > limits.maxNodesPerGraph) {
    return `O plano ${planName} executa pipelines de até ${limits.maxNodesPerGraph} nós; este tem ${graph.nodes.length}. Remova nós ou mude de plano (botão Conta).`;
  }

  for (const node of graph.nodes) {
    if (node.type !== "fork") continue;
    const branches = graph.edges.filter((e) => e.from === node.id).length;
    if (branches > limits.maxParallelBranches) {
      return `O plano ${planName} permite até ${limits.maxParallelBranches} ramos em paralelo por fork; o fork "${node.label ?? node.id}" abre ${branches}. Reduza os ramos ou mude de plano (botão Conta).`;
    }
  }
  return null;
}
