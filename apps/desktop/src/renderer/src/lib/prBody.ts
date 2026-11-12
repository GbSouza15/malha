import type { ReviewAuthor } from "@malha/engine/types";
import type { ReviewData } from "../../../shared/api";
import { t } from "./i18n";

// O texto do pull request a partir da revisão: resumo, quem fez o quê (agentes e pessoas) e a lista de arquivos.

const who = (a: ReviewAuthor) => (a.kind === "agent" ? t("{name} (agente, etapa {step})", { name: a.name, step: a.step }) : a.you ? t("Você ({name})", { name: a.name }) : a.name);
const keyOf = (a: ReviewAuthor) => (a.kind === "agent" ? `agent:${a.name}:${a.step}` : `person:${a.email.toLowerCase()}`);

export function prBody(data: ReviewData): string {
  const files = data.review.files;
  const add = files.reduce((s, f) => s + f.additions, 0);
  const del = files.reduce((s, f) => s + f.deletions, 0);
  const byAuthor = new Map<string, { author: ReviewAuthor; files: Set<string> }>();
  for (const f of files)
    for (const sha of f.commits) {
      const a = data.review.commits[sha]?.author;
      if (!a) continue;
      const k = keyOf(a);
      const e = byAuthor.get(k) ?? { author: a, files: new Set<string>() };
      e.files.add(f.path);
      byAuthor.set(k, e);
    }
  const lines = [
    `## ${t("Resumo")}`,
    "",
    t("{n} arquivo(s) alterado(s), +{add} −{del}.", { n: files.length, add, del }),
    "",
    `## ${t("Quem fez")}`,
    "",
    ...[...byAuthor.values()].map((e) => `- ${who(e.author)}: ${[...e.files].map((p) => `\`${p}\``).join(", ")}`),
    "",
    `## ${t("Arquivos")}`,
    "",
    ...files.map((f) => `- \`${f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}\` (+${f.additions} −${f.deletions})`),
    "",
    `_${t("Revisado no Malha.")}_`,
  ];
  return lines.join("\n");
}
