import { GraduationCap, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { Lesson } from "../../../shared/api";
import { LESSON_MAX_CHARS } from "../../../shared/lessons";
import { intlLocale, t } from "../lib/i18n";
import { useLessons } from "../state/lessons";

// As lições de um agente (ou de uma etapa): o que você já corrigiu e ele recebe como regra. Dá para editar,
// desligar (fica guardada, mas não vai) e apagar, ou escrever uma nova à mão.

const SOURCE = (): Record<Lesson["source"], string> => ({
  approval: t("da aprovação"),
  review: t("da revisão"),
  manual: t("escrita por você"),
});
const EMPTY: Lesson[] = [];

function LessonRow({ lesson }: { lesson: Lesson }) {
  const [text, setText] = useState(lesson.text);
  useEffect(() => setText(lesson.text), [lesson.text]);
  const save = (patch: Partial<Lesson>) => void useLessons.getState().save({ ...lesson, ...patch });
  const when = new Date(lesson.createdAt).toLocaleDateString(intlLocale(), { day: "2-digit", month: "short" });
  return (
    <li className={`lesson${lesson.enabled ? "" : " is-off"}`}>
      <input
        type="checkbox"
        checked={lesson.enabled}
        onChange={(e) => save({ enabled: e.target.checked })}
        title={lesson.enabled ? t("Ligada: vai para o agente") : t("Desligada: fica guardada, mas não vai")}
        aria-label={t("Ligada")}
      />
      <div className="lesson-body">
        <textarea
          rows={1}
          value={text}
          maxLength={LESSON_MAX_CHARS}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => text.trim() && text.trim() !== lesson.text && save({ text: text.trim() })}
          aria-label={t("Lição")}
        />
        <span className="lesson-meta muted">
          {SOURCE()[lesson.source]} · {when}
        </span>
      </div>
      <button className="icon-btn" onClick={() => void useLessons.getState().remove(lesson)} title={t("Apagar a lição")} aria-label={t("Apagar a lição")}>
        <Trash2 size={13} aria-hidden />
      </button>
    </li>
  );
}

export function LessonsEditor({ lessonKey, agentName, compact }: { lessonKey: string; agentName: string; compact?: boolean }) {
  const lessons = useLessons((s) => s.byKey[lessonKey]) ?? EMPTY;
  const error = useLessons((s) => s.error);
  const [draft, setDraft] = useState("");

  useEffect(() => void useLessons.getState().load(lessonKey), [lessonKey]);

  const add = async () => {
    const text = draft.trim();
    if (!text) return;
    if (await useLessons.getState().save({ key: lessonKey, agent: agentName, text, source: "manual" })) setDraft("");
  };
  const on = lessons.filter((l) => l.enabled).length;

  return (
    <section className={`lessons${compact ? " is-compact" : ""}`} aria-label={t("Lições")}>
      <header className="lessons-head">
        <GraduationCap size={15} aria-hidden />
        <strong>{t("Lições")}</strong>
        <span className="muted">{lessons.length === 0 ? t("nenhuma ainda") : on === 1 ? t("1 ligada") : t("{n} ligadas", { n: on })}</span>
      </header>
      <p className="field-hint">
        {t("O que você já corrigiu: {name} recebe cada lição ligada como regra, em todas as próximas vezes. Elas nascem quando você devolve um trabalho na aprovação ou comenta um trecho na revisão marcando “lição”.", { name: agentName })}
      </p>
      {lessons.length > 0 && (
        <ul className="lesson-list">
          {lessons.map((l) => (
            <LessonRow key={l.id} lesson={l} />
          ))}
        </ul>
      )}
      <div className="lesson-add">
        <input
          value={draft}
          maxLength={LESSON_MAX_CHARS}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void add()}
          placeholder={t("Ex.: escreva as mensagens de erro em inglês")}
          aria-label={t("Nova lição")}
        />
        <button disabled={!draft.trim()} onClick={() => void add()}>
          <Plus size={14} aria-hidden /> {t("Adicionar")}
        </button>
      </div>
      {error && <p className="field-error">{error}</p>}
    </section>
  );
}

/** Quantas lições ligadas um agente tem (para mostrar no cabeçalho). */
export function useLessonCount(key: string): number {
  const lessons = useLessons((s) => s.byKey[key]) ?? EMPTY;
  useEffect(() => void useLessons.getState().load(key), [key]);
  return lessons.filter((l) => l.enabled).length;
}
