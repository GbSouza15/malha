import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { QuestionPrompt } from "../../../shared/api";
import { t } from "../lib/i18n";

// As perguntas de múltipla escolha de um agente: uma de cada vez, com as opções, uma resposta livre e o atalho do
// teclado. "Pular" deixa a pergunta sem resposta (o agente segue com a opção mais segura e diz qual foi).

const LETTERS = "ABCD";

export function QuestionCard({ prompt, who, onAnswer }: { prompt: QuestionPrompt; who: string; onAnswer: (answers: Record<string, string> | null) => void }) {
  const qs = prompt.questions;
  const [idx, setIdx] = useState(0);
  const [picks, setPicks] = useState<number[][]>(() => qs.map(() => []));
  const [other, setOther] = useState<string[]>(() => qs.map(() => ""));
  const [skipped, setSkipped] = useState<boolean[]>(() => qs.map(() => false));
  const box = useRef<HTMLDivElement>(null);
  const q = qs[idx]!;
  const last = idx === qs.length - 1;

  useEffect(() => box.current?.focus(), [idx]);

  const answerOf = (i: number) => {
    const free = other[i]!.trim();
    const chosen = picks[i]!.map((k) => qs[i]!.options[k]!.label);
    return (qs[i]!.multiSelect ? [...chosen, ...(free ? [free] : [])] : free ? [free] : chosen).join(", ");
  };
  const has = !!answerOf(idx);

  const pick = (k: number) => {
    if (k >= q.options.length) return;
    setPicks((p) => p.map((x, i) => (i !== idx ? x : q.multiSelect ? (x.includes(k) ? x.filter((y) => y !== k) : [...x, k].sort()) : [k])));
    if (!q.multiSelect) setOther((o) => o.map((x, i) => (i === idx ? "" : x)));
  };

  const finish = (skip: boolean[]) => {
    const out: Record<string, string> = {};
    qs.forEach((x, i) => {
      const a = skip[i] ? "" : answerOf(i);
      if (a) out[x.question] = a;
    });
    onAnswer(Object.keys(out).length ? out : null);
  };

  const advance = (skip: boolean) => {
    const next = skipped.map((x, i) => (i === idx ? skip : x));
    setSkipped(next);
    if (last) finish(next);
    else setIdx(idx + 1);
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target instanceof HTMLInputElement) {
      if (e.key === "Enter" && has) {
        e.preventDefault();
        advance(false);
      }
      return;
    }
    const k = LETTERS.indexOf(e.key.toUpperCase());
    if (k >= 0 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      pick(k);
    } else if (e.key === "Enter" && has) {
      e.preventDefault();
      advance(false);
    }
  };

  return (
    <div className="chat-ask q-card" role="group" aria-label={t("{name} precisa de uma resposta", { name: who })} tabIndex={-1} ref={box} onKeyDown={onKey}>
      <div className="q-head">
        <span className="chat-ask-dot" aria-hidden />
        <strong>{t("{name} precisa de uma resposta", { name: who })}</strong>
        <span className="spacer" />
        {qs.length > 1 && <span className="q-count">{t("{i} de {n}", { i: idx + 1, n: qs.length })}</span>}
      </div>
      {q.header && <span className="q-topic">{q.header}</span>}
      <p className="q-text">{q.question}</p>
      <div className="q-options" role={q.multiSelect ? "group" : "radiogroup"} aria-label={q.question}>
        {q.options.map((o, k) => {
          const on = picks[idx]!.includes(k);
          return (
            <button key={k} role={q.multiSelect ? "checkbox" : "radio"} aria-checked={on} className={`q-option${on ? " on" : ""}`} onClick={() => pick(k)}>
              <span className={`q-mark${q.multiSelect ? " square" : ""}`} aria-hidden />
              <span className="q-option-body">
                <span className="q-option-label">{o.label}</span>
                {o.description && <span className="q-option-desc">{o.description}</span>}
              </span>
              <kbd className="q-key">{LETTERS[k]}</kbd>
            </button>
          );
        })}
      </div>
      <input
        className="q-other"
        value={other[idx]}
        placeholder={t("Outra resposta…")}
        aria-label={t("Outra resposta")}
        maxLength={2000}
        onChange={(e) => {
          const v = e.target.value;
          setOther((o) => o.map((x, i) => (i === idx ? v : x)));
          if (!q.multiSelect && v.trim()) setPicks((p) => p.map((x, i) => (i === idx ? [] : x)));
        }}
      />
      <div className="row q-foot">
        <span className="muted small">{q.multiSelect ? t("{keys} marca · pode mais de uma · Enter envia", { keys: `A–${LETTERS[q.options.length - 1]}` }) : t("{keys} escolhe · Enter envia", { keys: `A–${LETTERS[q.options.length - 1]}` })}</span>
        <span className="spacer" />
        <button onClick={() => advance(true)}>{t("Pular")}</button>
        <button className="ask-yes" disabled={!has} onClick={() => advance(false)}>
          {last ? t("Enviar") : t("Próxima")}
        </button>
      </div>
    </div>
  );
}

/** As perguntas já respondidas, recolhidas numa linha cada (na conversa). */
export function AnsweredQuestions({ items }: { items: Array<{ question: string; answer: string }> }) {
  if (!items.length) return <div className="q-answered muted small">{t("Você pulou a pergunta: o agente seguiu com a opção mais segura.")}</div>;
  return (
    <div className="q-answered">
      {items.map((a, i) => (
        <div key={i} className="q-answered-row">
          <span className="muted small">{t("Você respondeu")}</span>
          <span className="q-answered-q">{a.question}</span>
          <strong>{a.answer}</strong>
        </div>
      ))}
    </div>
  );
}
