import { ArrowUp, Code2, Copy, MessageSquare, Plus, Square } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { t } from "../lib/i18n";
import { useDraft } from "../state/draft";
import { useDrafts } from "../state/drafts";
import { initTalkListeners, TALK_AGENT, useTalk } from "../state/talk";
import { useUi } from "../state/ui";
import { Markdown } from "./Markdown";
import { useModels } from "../state/models";

import { SelectValue } from "./controls";
import { useStickToBottom } from "../lib/stickToBottom";
// O modo Conversa: só conversar com a IA, sem projeto e sem ferramentas. As conversas ficam à esquerda; a resposta
// aparece enquanto a IA escreve; "Levar para o Código" põe o texto no campo da sessão do projeto.

export function TalkView() {
  const conversations = useTalk((s) => s.conversations);
  const current = useTalk((s) => s.current);
  const messages = useTalk((s) => s.messages);
  const busy = useTalk((s) => s.busy);
  const loaded = useTalk((s) => s.loaded);
  const model = useTalk((s) => s.model);
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const colRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    initTalkListeners();
    if (!useTalk.getState().loaded) void useTalk.getState().load();
  }, []);
  // Segue a resposta chegando (o conteúdo cresce) só se você estiver no fim.
  const sentByYou = messages.reduce((n, m) => (m.role === "user" ? n + 1 : n), 0);
  useStickToBottom(scrollRef, [messages.length], `${current?.id ?? ""}:${sentByYou}`, colRef);
  useEffect(() => {
    inputRef.current?.focus();
  }, [current?.id]);

  const submit = async () => {
    const v = text.trim();
    if (!v || busy) return;
    setText("");
    if (!(await useTalk.getState().send(v))) setText((now) => now || v);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  };
  const fresh = () => {
    void useTalk.getState().select(null);
    setText("");
    inputRef.current?.focus();
  };

  return (
    <div className="talk">
      <aside className="talk-side" aria-label={t("Conversas")}>
        <button className="talk-new" onClick={fresh}>
          <Plus size={14} aria-hidden /> {t("Nova conversa")}
        </button>
        <ul className="talk-list">
          {conversations.map((c) => (
            <li key={c.id}>
              <button className={`talk-item${current?.id === c.id ? " on" : ""}`} onClick={() => void useTalk.getState().select(c.id)} title={c.title}>
                <MessageSquare size={13} aria-hidden />
                <span className="talk-item-title">{c.title}</span>
                {c.busy && <span className="live-dot" aria-label={t("respondendo")} />}
              </button>
            </li>
          ))}
          {loaded && !conversations.length && <li className="muted talk-none">{t("Suas conversas aparecem aqui.")}</li>}
        </ul>
      </aside>
      <section className="talk-main" aria-label={t("Conversa")}>
        <div className="talk-scroll" ref={scrollRef}>
          <div className="talk-col" ref={colRef}>
            {!current && !messages.length && (
              <div className="talk-hello">
                <h2>{t("Sobre o que vamos conversar?")}</h2>
                <p className="muted">{t("Tire dúvidas, pense uma solução, peça um trecho de código. Quando for mexer no projeto, leve para o modo Código.")}</p>
              </div>
            )}
            {messages.map((m) => (m.role === "user" ? <YouMsg key={`${m.seq}-${m.ts}`} text={m.text} /> : <AiMsg key={`${m.seq}-${m.ts}`} text={m.text} failed={m.status === "failed"} cancelled={m.status === "cancelled"} />))}
            {busy && <LiveReply />}
          </div>
        </div>
        <div className="talk-composer team-composer">
          <div className="team-input" onClick={(e) => e.target === e.currentTarget && inputRef.current?.focus()}>
            <textarea ref={inputRef} rows={2} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} placeholder={t("Pergunte qualquer coisa…")} aria-label={t("Mensagem")} />
            <div className="team-composer-actions">
              <TalkModel value={model} />
              <span className="spacer" />
              {busy && (
                <button className="team-stop" onClick={() => void useTalk.getState().cancel()} title={t("Para a resposta")}>
                  <Square size={10} fill="currentColor" aria-hidden /> {t("Parar")}
                </button>
              )}
              <button className="team-send" disabled={!text.trim() || busy} onClick={() => void submit()} aria-label={t("Enviar")} title={t("Enviar (Enter)")}>
                <ArrowUp size={15} strokeWidth={2} aria-hidden />
              </button>
            </div>
          </div>
          <p className="talk-foot">{t("Sem projeto e sem ferramentas: só conversa, por isso responde mais rápido.")}</p>
        </div>
      </section>
    </div>
  );
}

/** O modelo da conversa, numa lista curta (os apelidos, que acompanham a versão mais nova). */
function TalkModel({ value }: { value: string }) {
  const list = useModels((s) => s.list);
  const load = useModels((s) => s.load);
  useEffect(() => {
    if (!list) void load();
  }, [list, load]);
  const models = (list?.models ?? []).filter((m) => !m.value.startsWith("claude-"));
  return (
    <select className="talk-model" value={value} onChange={(e) => useTalk.getState().setModel(e.target.value)} aria-label={t("Modelo")}>
      <SelectValue />
      <option value="">{t("Padrão da assinatura")}</option>
      {models.map((m) => (
        <option key={m.value} value={m.value}>
          {m.name}
        </option>
      ))}
      {value && !models.some((m) => m.value === value) && <option value={value}>{value}</option>}
    </select>
  );
}

function YouMsg({ text }: { text: string }) {
  return (
    <div className="gc-msg role-you">
      <div className="gc-body">
        <div className="gc-bubble">
          <Markdown text={text} />
        </div>
      </div>
    </div>
  );
}

function AiMsg({ text, failed, cancelled }: { text: string; failed?: boolean; cancelled?: boolean }) {
  const notify = useUi((s) => s.notify);
  const toCode = () => {
    useDraft.getState().put({ text, files: [] });
    useUi.getState().setView("team");
    notify({ kind: "info", text: t("Texto levado para o campo da sessão. Revise e envie quando quiser.") });
  };
  return (
    <div className="gc-msg role-ai talk-ai">
      <div className="gc-body">
        <div className={`gc-bubble${failed ? " failed" : ""}`}>{text ? <Markdown text={text} /> : <p className="muted">{cancelled ? t("(parada)") : t("(sem texto)")}</p>}</div>
        {text && (
          <div className="talk-acts">
            <button className="link-btn" onClick={() => void navigator.clipboard.writeText(text).then(() => notify({ kind: "info", text: t("Copiado.") }))}>
              <Copy size={12} aria-hidden /> {t("Copiar")}
            </button>
            <button className="link-btn" onClick={toCode} title={t("Põe esta resposta no campo da sessão do projeto, no modo Código")}>
              <Code2 size={12} aria-hidden /> {t("Levar para o Código")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** A resposta enquanto a IA escreve (ou "pensando…" antes da primeira palavra). */
function LiveReply() {
  const runId = useTalk((s) => s.runId);
  const partial = useTalk((s) => s.partial);
  const draft = useDrafts((s) => (runId ? s.byRun[runId]?.[TALK_AGENT] : undefined));
  const text = draft?.kind === "text" && draft.text ? draft.text : partial;
  return (
    <div className="gc-msg role-ai talk-ai" aria-live="polite">
      <div className="gc-body">
        {text ? (
          <div className="gc-bubble gc-draft">
            <Markdown text={text} />
          </div>
        ) : (
          <p className="muted talk-thinking">
            <span className="live-dot" aria-hidden /> {t("pensando…")}
          </p>
        )}
      </div>
    </div>
  );
}
