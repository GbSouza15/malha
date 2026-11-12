import { parseGraph } from "@malha/graph-schema";
import { CATEGORY_LABEL, type Template } from "@malha/templates";

/** Embutidos primeiro; os do servidor entram depois, sem repetir id (assim o servidor pode ampliar a lista sem nova versão do app). */
export function mergeTemplates(builtIn: Template[], remote: Array<Omit<Template, "graph" | "category"> & { category: string; graph: unknown }>): Template[] {
  const known = new Set(builtIn.map((t) => t.id));
  const extra: Template[] = [];
  for (const r of remote) {
    if (known.has(r.id)) continue;
    try {
      const category = r.category in CATEGORY_LABEL ? (r.category as Template["category"]) : "basico";
      extra.push({ id: r.id, title: r.title, summary: r.summary, usesAi: r.usesAi, category, graph: parseGraph(r.graph) });
      known.add(r.id);
    } catch {
      // formato que este app não entende: ignora só esse modelo
    }
  }
  return [...builtIn, ...extra];
}
