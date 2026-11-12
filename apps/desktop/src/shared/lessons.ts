import type { Graph } from "@malha/graph-schema";

// Lições por agente: o que você corrigiu (ao devolver um trabalho na aprovação, ou comentando na revisão) vira uma
// regra que o agente recebe dali em diante. Cada lição é de um agente salvo (pelo id dele) ou, numa etapa de
// pipeline sem agente salvo, daquela etapa ("etapa:<pipeline>/<etapa>"). Ficam só no Malha.

export type LessonSource = "approval" | "review" | "manual";

export interface Lesson {
  id: string;
  /** De quem é: o id de um agente salvo, ou `etapa:<pipeline>/<etapa>`. */
  key: string;
  /** O nome de quem aprendeu (para as listas). */
  agent: string;
  text: string;
  /** Desligada, fica guardada mas não vai para o agente. */
  enabled: boolean;
  source: LessonSource;
  /** A execução em que você corrigiu. */
  runId?: string;
  createdAt: string;
}

export interface LessonInput {
  id?: string;
  key: string;
  agent: string;
  text: string;
  enabled?: boolean;
  source?: LessonSource;
  runId?: string;
}

/** Quantas lições (e quanto texto) vão para cada agente: as mais novas primeiro, o resto fica de fora. */
export const LESSONS_MAX = 30;
export const LESSONS_CHARS = 6000;
export const LESSON_MAX_CHARS = 600;

const STEP_PREFIX = "etapa:";

/** A chave de uma etapa: o agente salvo de onde ela veio, ou a própria etapa. */
export function lessonKey(graphId: string, node: { id: string; agentId?: string; fromAgent?: string }): string {
  return node.agentId || node.fromAgent || `${STEP_PREFIX}${graphId}/${node.id}`;
}
export const isStepKey = (key: string) => key.startsWith(STEP_PREFIX);

/** O texto que entra nas instruções do agente (vazio, sem lições ligadas). */
export function lessonsBlock(lessons: Lesson[]): string {
  const on = lessons
    .filter((l) => l.enabled && l.text.trim())
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, LESSONS_MAX);
  const lines: string[] = [];
  let used = 0;
  for (const l of on) {
    const line = `- ${l.text.trim().replace(/\s*\n\s*/g, " ")}`;
    if (used + line.length > LESSONS_CHARS) break;
    lines.push(line);
    used += line.length;
  }
  if (!lines.length) return "";
  return `\n\n# Lições das revisões anteriores\nVocê já foi corrigido nestes pontos antes. Siga sempre, a não ser que o pedido de agora diga o contrário:\n${lines.join("\n")}`;
}

/** Cada agente do pipeline recebe as lições dele. */
export function withLessons(graph: Graph, lessonsOf: (key: string) => Lesson[]): Graph {
  let changed = false;
  const nodes = graph.nodes.map((n) => {
    if (n.type !== "agent") return n;
    const block = lessonsBlock(lessonsOf(lessonKey(graph.id, n)));
    if (!block) return n;
    changed = true;
    return { ...n, systemPrompt: n.systemPrompt + block };
  });
  return changed ? { ...graph, nodes } : graph;
}

/** Confere e limpa o que chega do renderer. */
export function cleanLessonInput(raw: unknown): LessonInput {
  const x = (raw ?? {}) as Record<string, unknown>;
  const text = typeof x.text === "string" ? x.text.trim() : "";
  const key = typeof x.key === "string" ? x.key.trim() : "";
  if (!key) throw new Error("lição sem dono");
  if (!text) throw new Error("escreva a lição");
  if (text.length > LESSON_MAX_CHARS) throw new Error(`a lição passou de ${LESSON_MAX_CHARS} caracteres: deixe só a regra`);
  const source = x.source === "approval" || x.source === "review" ? x.source : "manual";
  return {
    ...(typeof x.id === "string" && x.id ? { id: x.id } : {}),
    key,
    agent: typeof x.agent === "string" && x.agent.trim() ? x.agent.trim() : key,
    text,
    enabled: x.enabled !== false,
    source,
    ...(typeof x.runId === "string" && x.runId ? { runId: x.runId } : {}),
  };
}
