import { create } from "zustand";
import type { Lesson, LessonInput } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { t } from "../lib/i18n";
import { lessonKey } from "../../../shared/lessons";
import { useAgents } from "./agents";
import { useEditor } from "./editor";
import { useUi } from "./ui";

// As lições de cada agente (ou etapa), carregadas sob demanda.

interface LessonsState {
  byKey: Record<string, Lesson[]>;
  error: string | null;
  load(key: string): Promise<void>;
  save(input: LessonInput): Promise<Lesson | null>;
  remove(lesson: Lesson): Promise<void>;
  /** Da aprovação de um agente numa execução em andamento. */
  fromRun(runId: string, nodeId: string, text: string): Promise<void>;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(err));

const put = (list: Lesson[] | undefined, l: Lesson) => [l, ...(list ?? []).filter((x) => x.id !== l.id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

export const useLessons = create<LessonsState>((set, get) => ({
  byKey: {},
  error: null,
  async load(key) {
    try {
      const list = await bridge.lessons.list(key);
      set({ byKey: { ...get().byKey, [key]: list } });
    } catch (err) {
      set({ error: errorText(err) });
    }
  },
  async save(input) {
    set({ error: null });
    try {
      const l = await bridge.lessons.save(input);
      set({ byKey: { ...get().byKey, [l.key]: put(get().byKey[l.key], l) } });
      return l;
    } catch (err) {
      set({ error: errorText(err) });
      return null;
    }
  },
  async remove(lesson) {
    try {
      await bridge.lessons.remove(lesson.id);
      set({ byKey: { ...get().byKey, [lesson.key]: (get().byKey[lesson.key] ?? []).filter((x) => x.id !== lesson.id) } });
    } catch (err) {
      set({ error: errorText(err) });
    }
  },
  async fromRun(runId, nodeId, text) {
    try {
      const l = await bridge.lessons.fromRun({ runId, nodeId, text });
      set({ byKey: { ...get().byKey, [l.key]: put(get().byKey[l.key], l) } });
      useUi.getState().notify({ kind: "info", text: t("Lição guardada: {agent} recebe isto nas próximas vezes.", { agent: l.agent }) });
    } catch (err) {
      useUi.getState().notify({ kind: "error", text: t("Não foi possível guardar a lição: {error}", { error: errorText(err) }) });
    }
  },
}));

/** Salva como lição e avisa (comentários da revisão). */
export async function rememberLesson(input: LessonInput): Promise<void> {
  const l = await useLessons.getState().save(input);
  useUi.getState().notify(
    l
      ? { kind: "info", text: t("Lição guardada: {agent} recebe isto nas próximas vezes.", { agent: l.agent }) }
      : { kind: "error", text: t("Não foi possível guardar a lição: {error}", { error: useLessons.getState().error ?? "" }) },
  );
}

/** De quem é a lição de um trecho revisado: o agente da etapa no pipeline aberto, um agente salvo com esse nome, ou a etapa. */
export function reviewLessonKey(graphId: string | undefined, step: string, agentName: string): string {
  const ed = useEditor.getState();
  if (graphId && ed.meta.id === graphId) {
    const spec = ed.nodes.find((n) => n.id === step)?.data.spec as { agentId?: string } | undefined;
    if (spec) return lessonKey(graphId, { id: step, ...(spec.agentId ? { agentId: spec.agentId } : {}) });
  }
  if (graphId?.startsWith("agente-")) return graphId.slice("agente-".length);
  const saved = useAgents.getState().agents.find((a) => a.name === agentName);
  if (saved) return saved.id;
  return lessonKey(graphId ?? "pipeline", { id: step });
}
