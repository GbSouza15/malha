import { Graph as GraphSchema, type Graph } from "@malha/graph-schema";
import { t } from "./i18n";

// O grafo que um pedido vai rodar (o time do projeto) conferido antes de ir para o processo principal.

export type Validation = { ok: true; graph: Graph } | { ok: false; issues: string[] };

export function validateGraph(input: unknown): Validation {
  const res = GraphSchema.safeParse(input);
  if (res.success) return { ok: true, graph: res.data };

  const raw = input as { nodes?: Array<{ id?: string }>; edges?: Array<{ id?: string }> };
  const issues = res.error.issues.map((issue) => {
    const [root, index, ...rest] = issue.path;
    const where = rest.length ? ` (${rest.map(String).join(".")})` : "";
    if (root === "nodes" && typeof index === "number")
      return t('Nó "{id}"{where}: {message}', { id: raw.nodes?.[index]?.id ?? index, where, message: issue.message });
    if (root === "edges" && typeof index === "number")
      return t('Aresta "{id}"{where}: {message}', { id: raw.edges?.[index]?.id ?? index, where, message: issue.message });
    return `${issue.path.map(String).join(".") || t("Grafo")}: ${issue.message}`;
  });
  return { ok: false, issues };
}
