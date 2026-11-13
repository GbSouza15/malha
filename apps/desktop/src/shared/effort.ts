import type { EffortLevel } from "./api";

/** Quanto o modelo pensa antes de agir, do mais leve ao mais pesado. Vazio é o padrão do modelo. */
export const EFFORT_LEVELS: readonly EffortLevel[] = ["low", "medium", "high", "xhigh", "max"];

export const isEffort = (v: unknown): v is EffortLevel => typeof v === "string" && (EFFORT_LEVELS as readonly string[]).includes(v);

/**
 * Os níveis a oferecer para um modelo: os que ele aceita, ou todos quando não se sabe. Uma lista vazia quer dizer
 * que o modelo não tem esforço (o seletor some). O escolhido antes fica na lista, mesmo que o modelo novo não aceite,
 * para não sumir calado.
 */
export function effortOptions(supported: readonly EffortLevel[] | undefined, current?: EffortLevel): EffortLevel[] {
  const base = supported ? EFFORT_LEVELS.filter((e) => supported.includes(e)) : [...EFFORT_LEVELS];
  return current && !base.includes(current) ? [...base, current] : base;
}
