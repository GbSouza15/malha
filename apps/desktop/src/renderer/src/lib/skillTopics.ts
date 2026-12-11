import type { SkillSearchHit } from "../../../shared/api";
import { t } from "./i18n";

// Skills populares para programar, sem precisar buscar. O skills.sh não tem uma lista de "mais instaladas" na API, e o
// ranking geral mistura muito do que não é programação (vídeo, redes sociais). Então cada tema é uma busca comum
// ("code review", "testing"…): das primeiras respostas, as mais instaladas. A busca é por assunto; as primeiras são as
// que mais combinam, e entre elas a mais instalada costuma ser a boa.

export interface SkillTopic {
  label: string;
  /** O que buscar no skills.sh (em inglês, como as skills são escritas). */
  query: string;
}

export const SKILL_TOPICS: readonly SkillTopic[] = [
  { label: t("Revisão de código"), query: "code review" },
  { label: t("Testes"), query: "testing" },
  { label: t("Frontend"), query: "frontend" },
  { label: t("Segurança"), query: "security" },
  { label: t("Git"), query: "git" },
  { label: t("Depurar"), query: "debugging" },
  { label: t("Arquitetura"), query: "architecture" },
];

/** Quantas das primeiras respostas da busca entram na disputa por instalações. */
export const TOPIC_POOL = 8;
/** Quantas aparecem por tema. */
export const TOPIC_SHOWN = 5;

/** As mais instaladas entre as que mais combinam com o tema. */
export function popularHits(hits: readonly SkillSearchHit[], pool = TOPIC_POOL, shown = TOPIC_SHOWN): SkillSearchHit[] {
  return [...hits.slice(0, pool)].sort((a, b) => b.installs - a.installs).slice(0, shown);
}
