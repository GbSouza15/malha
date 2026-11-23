import { ArrowRight, Check, Copy, CornerDownLeft, X } from "lucide-react";
import { useMemo, useState } from "react";
import { t } from "../lib/i18n";
import { buildTranscript, type TranscriptItem } from "../lib/transcript";
import { eventList } from "../lib/runview";
import { useAgents } from "../state/agents";
import { useEditor } from "../state/editor";
import { useRun } from "../state/run";
import { useUi } from "../state/ui";
import { AgentAvatar } from "./cosmos/AgentAvatar";
import { FileList } from "./Files";
import { NodeIcon } from "./icons";
import { Markdown } from "./Markdown";

/** Nome e rosto de cada etapa: o do pipeline aberto ou, numa run de outro, o nome guardado para o relatório. */
function useWho() {
  const nodes = useEditor((s) => s.nodes);
  const labels = useUi((s) => s.reportLabels);
  const agents = useAgents((s) => s.agents);
  return useMemo(() => {
    const byId = new Map(nodes.map((n) => [n.id, n.data.spec]));
    const name = (id: string) => labels?.[id] ?? (byId.get(id)?.label?.trim() || id);
    const face = (id: string, size = 22) => {
      const spec = byId.get(id);
      const profile = spec?.type === "agent" && spec.agentId ? agents.find((a) => a.id === spec.agentId) : undefined;
      if (profile) return <AgentAvatar icon={profile.icon} size={size} />;
      return (
        <span className={`who-icon node-${spec?.type ?? "agent"}`}>
          <NodeIcon type={spec?.type ?? "agent"} size={13} />
        </span>
      );
    };
    return { name, face };
  }, [nodes, labels, agents]);
}

export function CopyButton({ text, label = t("Copiar") }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="icon-btn"
      title={label}
      aria-label={label}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        });
      }}
    >
      {done ? <Check size={13} /> : <Copy size={13} />}
    </button>
  );
}

const secs = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

function Item({ it, who }: { it: TranscriptItem; who: ReturnType<typeof useWho> }) {
  switch (it.kind) {
    case "task":
      return (
        <div className="tx-item tx-task">
          <div className="tx-head">
            <span className="tx-who">{t("Você")}</span>
            <span className="tx-what">{t("pediu")}</span>
          </div>
          <div className="tx-bubble">
            <Markdown text={it.text} />
            <FileList files={it.attachments} />
          </div>
        </div>
      );
    case "input":
      return (
        <details className="tx-item tx-input">
          <summary className="tx-head">
            {who.face(it.nodeId, 18)}
            <span className="tx-who">{who.name(it.nodeId)}</span>
            <span className="tx-what">{it.visit > 1 ? t("recebeu (vez {n})", { n: it.visit }) : t("recebeu")}</span>
            {it.attachments.length > 0 && <span className="tx-tag">{t("{n} anexo(s)", { n: it.attachments.length })}</span>}
            <span className="tx-hint">{t("ver a entrada completa")}</span>
          </summary>
          <div className="tx-bubble is-quiet">
            <div className="tx-actions">
              <CopyButton text={it.prompt} label={t("Copiar a entrada")} />
            </div>
            <Markdown text={it.prompt} />
            <FileList files={it.attachments} />
          </div>
        </details>
      );
    case "output":
      return (
        <div className="tx-item tx-output">
          <div className="tx-head">
            {who.face(it.nodeId)}
            <span className="tx-who">{who.name(it.nodeId)}</span>
            <span className="tx-what">{t("respondeu")}</span>
            <span className="tx-meta">
              {secs(it.durationMs)}
              {it.costUsd > 0 ? ` · ${t("US$ {value}", { value: it.costUsd.toFixed(4) })}` : ""}
            </span>
            <CopyButton text={it.text} label={t("Copiar a resposta")} />
          </div>
          <div className="tx-bubble">
            {it.text.trim() ? <Markdown text={it.text} /> : <p className="muted">{t("Sem texto na resposta.")}</p>}
            <FileList files={it.files} />
          </div>
        </div>
      );
    case "failed":
      return (
        <div className="tx-item tx-failed">
          <div className="tx-head">
            {who.face(it.nodeId)}
            <span className="tx-who">{who.name(it.nodeId)}</span>
            <span className="tx-what">{t("falhou")}</span>
          </div>
          <div className="tx-bubble">
            <p className="field-error">{it.error}</p>
          </div>
        </div>
      );
    case "call":
      return (
        <div className="tx-item tx-call">
          <div className="tx-head">
            {who.face(it.from, 18)}
            <span className="tx-who">{who.name(it.from)}</span>
            <ArrowRight size={13} className="tx-arrow" aria-label={t("pediu para")} />
            {who.face(it.to, 18)}
            <span className="tx-who">{who.name(it.to)}</span>
            <CopyButton text={it.request} label={t("Copiar o pedido")} />
          </div>
          <div className="tx-bubble is-call">
            <Markdown text={it.request} />
          </div>
        </div>
      );
    case "reply":
      return (
        <div className={`tx-item tx-reply${it.ok ? "" : " is-failed"}`}>
          <div className="tx-head">
            {who.face(it.to, 18)}
            <span className="tx-who">{who.name(it.to)}</span>
            <CornerDownLeft size={13} className="tx-arrow" aria-label={t("respondeu para")} />
            {who.face(it.from, 18)}
            <span className="tx-who">{who.name(it.from)}</span>
            {!it.ok && <span className="tx-tag is-err">{t("falhou")}</span>}
            <CopyButton text={it.result} label={t("Copiar o retorno")} />
          </div>
          <div className="tx-bubble is-call">
            <Markdown text={it.result} />
          </div>
        </div>
      );
  }
}

/** A conversa da execução mostrada: tudo, ou só o que envolve uma etapa. */
export function TranscriptPanel() {
  const open = useUi((s) => s.transcript);
  const setTranscript = useUi((s) => s.setTranscript);
  const log = useRun((s) => s.events);
  const status = useRun((s) => s.status);
  const who = useWho();
  const nodeId = open?.nodeId ?? null;
  // Montada só com o painel aberto (o invólucro do log muda a cada evento).
  const all = useMemo(() => (open ? buildTranscript(eventList(log)) : []), [open, log]);
  const items = useMemo(() => (open && nodeId ? buildTranscript(eventList(log), nodeId) : all), [open, log, nodeId, all]);
  const talkers = useMemo(() => [...new Set(all.flatMap((i) => ("nodeId" in i ? [i.nodeId] : [])))], [all]);
  if (!open) return null;
  return (
    <aside className="transcript" aria-label={t("Conversa da execução")}>
      <header className="transcript-head">
        <div>
          <h2>{t("Conversa da execução")}</h2>
          <p className="muted">{t("O que cada agente recebeu e respondeu, e o que pediram uns aos outros.")}</p>
        </div>
        <button className="icon-btn" onClick={() => setTranscript(null)} aria-label={t("Fechar")} title={t("Fechar")}>
          <X size={16} />
        </button>
      </header>
      {talkers.length > 1 && (
        <div className="transcript-filter" role="tablist" aria-label={t("Mostrar")}>
          <button role="tab" aria-selected={!nodeId} className={!nodeId ? "on" : ""} onClick={() => setTranscript({ nodeId: null })}>
            {t("Tudo")}
          </button>
          {talkers.map((id) => (
            <button key={id} role="tab" aria-selected={nodeId === id} className={nodeId === id ? "on" : ""} onClick={() => setTranscript({ nodeId: id })}>
              {who.face(id, 16)} {who.name(id)}
            </button>
          ))}
        </div>
      )}
      <div className="transcript-body">
        {items.length === 0 ? (
          <p className="note">{status === "idle" ? t("Execute o pipeline para ver a conversa aqui.") : t("Nenhum agente recebeu pedido ainda.")}</p>
        ) : (
          items.map((it) => <Item key={it.key} it={it} who={who} />)
        )}
        {status === "running" && <p className="tx-live">{t("Trabalhando…")}</p>}
      </div>
    </aside>
  );
}
