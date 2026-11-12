import type { ConflictFile, MergeSegment } from "@malha/engine/types";
import { Bot, Check, GitMerge, Undo2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { t } from "../lib/i18n";
import { buildMerged, type BlockChoice } from "../lib/mergeText";
import { useMerge } from "../state/merge";
import { useRun } from "../state/run";

// O merge em andamento: cada conflito em três colunas (a sua versão, a base e a da outra branch). Você escolhe uma,
// as duas, ou escreve o resultado; ou pede a um agente e aprova o que ele fez. Nada chega à sua branch até concluir.

type Conflict = Extract<MergeSegment, { kind: "conflict" }>;

function Lines({ lines, tone }: { lines: string[]; tone: "ours" | "base" | "theirs" | "ctx" }) {
  return (
    <pre className={`mg-lines is-${tone}`}>
      {lines.length ? lines.map((l) => l.replace(/\r$/, "")).join("\n") : <span className="muted">{t("(vazio)")}</span>}
    </pre>
  );
}

/** Texto igual dos dois lados: mostra só as pontas quando é comprido. */
function Context({ lines }: { lines: string[] }) {
  if (lines.length <= 8) return <Lines lines={lines} tone="ctx" />;
  return (
    <>
      <Lines lines={lines.slice(0, 3)} tone="ctx" />
      <div className="mg-gap">{t("… {n} linhas iguais", { n: lines.length - 6 })}</div>
      <Lines lines={lines.slice(-3)} tone="ctx" />
    </>
  );
}

function Block({ seg, choice, onChoose, target, source }: { seg: Conflict; choice?: BlockChoice; onChoose(c: BlockChoice): void; target: string; source: string }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(() => [...seg.ours, ...seg.theirs].join("\n"));
  const is = (k: BlockChoice["kind"]) => choice?.kind === k;
  return (
    <div className={`mg-block${choice ? " is-chosen" : ""}`}>
      <div className="mg-cols">
        <div className={`mg-col${is("ours") || is("both") ? " is-picked" : ""}`}>
          <span className="mg-col-head">{t("Sua versão ({branch})", { branch: target })}</span>
          <Lines lines={seg.ours} tone="ours" />
        </div>
        <div className="mg-col">
          <span className="mg-col-head">{t("Base (antes das duas)")}</span>
          <Lines lines={seg.base} tone="base" />
        </div>
        <div className={`mg-col${is("theirs") || is("both") ? " is-picked" : ""}`}>
          <span className="mg-col-head">{t("A outra ({branch})", { branch: source })}</span>
          <Lines lines={seg.theirs} tone="theirs" />
        </div>
      </div>
      <div className="mg-actions">
        <button className={is("ours") ? "on" : undefined} onClick={() => onChoose({ kind: "ours" })}>
          {t("Usar a minha")}
        </button>
        <button className={is("theirs") ? "on" : undefined} onClick={() => onChoose({ kind: "theirs" })}>
          {t("Usar a outra")}
        </button>
        <button className={is("both") ? "on" : undefined} onClick={() => onChoose({ kind: "both" })}>
          {t("Usar as duas")}
        </button>
        <button className={is("custom") ? "on" : undefined} onClick={() => setEditing((e) => !e)}>
          {t("Escrever o resultado")}
        </button>
        {choice && (
          <span className="mg-ok">
            <Check size={13} aria-hidden /> {t("resolvido")}
          </span>
        )}
      </div>
      {editing && (
        <div className="mg-edit">
          <textarea rows={Math.min(14, Math.max(3, text.split("\n").length))} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
          <button
            className="primary"
            onClick={() => {
              onChoose({ kind: "custom", text });
              setEditing(false);
            }}
          >
            {t("Usar este texto")}
          </button>
        </div>
      )}
    </div>
  );
}

function FileEditor({ file, target, source }: { file: ConflictFile; target: string; source: string }) {
  const busy = useMerge((s) => s.busy);
  const [choices, setChoices] = useState<Record<number, BlockChoice>>({});
  const [whole, setWhole] = useState<string | null>(null);
  const blocks = file.segments.flatMap((s, i) => (s.kind === "conflict" ? [i] : []));
  const merged = useMemo(() => buildMerged(file.segments, choices), [file.segments, choices]);
  const resolve = useMerge.getState().resolve;

  if (file.binary || file.deletedIn) {
    return (
      <div className="mg-file">
        <p>
          {file.binary
            ? t("Arquivo binário: fique com uma das versões inteiras.")
            : file.deletedIn === "ours"
              ? t("A sua branch ({branch}) apagou este arquivo e a outra mudou.", { branch: target })
              : t("A outra branch ({branch}) apagou este arquivo e a sua mudou.", { branch: source })}
        </p>
        <div className="mg-actions">
          <button disabled={busy} onClick={() => void resolve(file.path, { take: "ours" })}>
            {t("Ficar com a minha")}
          </button>
          <button disabled={busy} onClick={() => void resolve(file.path, { take: "theirs" })}>
            {t("Ficar com a outra")}
          </button>
        </div>
      </div>
    );
  }

  if (whole !== null) {
    return (
      <div className="mg-file">
        <textarea className="mg-whole" value={whole} onChange={(e) => setWhole(e.target.value)} spellCheck={false} />
        <div className="mg-actions">
          <button className="primary" disabled={busy} onClick={() => void resolve(file.path, { content: whole })}>
            {t("Salvar o arquivo")}
          </button>
          <button onClick={() => setWhole(null)}>{t("Voltar aos blocos")}</button>
        </div>
      </div>
    );
  }

  if (file.resolved) {
    return (
      <div className="mg-file">
        <p className="mg-agent-note">
          <Bot size={14} aria-hidden /> {t("Sem marcadores de conflito: um agente (ou você) já resolveu. Confira e aprove.")}
        </p>
        <Lines lines={file.content.split("\n")} tone="ctx" />
        <div className="mg-actions">
          <button className="primary" disabled={busy} onClick={() => void resolve(file.path, { content: file.content })}>
            <Check size={13} aria-hidden /> {t("Aprovar")}
          </button>
          <button onClick={() => setWhole(file.content)}>{t("Editar")}</button>
        </div>
      </div>
    );
  }

  return (
    <div className="mg-file">
      {file.segments.map((s, i) =>
        s.kind === "text" ? (
          <Context key={i} lines={s.lines} />
        ) : (
          <Block key={i} seg={s} choice={choices[i]} onChoose={(c) => setChoices((x) => ({ ...x, [i]: c }))} target={target} source={source} />
        ),
      )}
      <div className="mg-file-foot">
        <span className="muted">{t("{done} de {total} conflitos resolvidos", { done: blocks.filter((b) => choices[b]).length, total: blocks.length })}</span>
        <span className="spacer" />
        <button onClick={() => setWhole(file.content)}>{t("Editar o arquivo inteiro")}</button>
        <button className="primary" disabled={busy || merged === null} onClick={() => merged !== null && void resolve(file.path, { content: merged })}>
          {t("Aplicar neste arquivo")}
        </button>
      </div>
    </div>
  );
}

export function MergePanel() {
  const st = useMerge((s) => s.state);
  const busy = useMerge((s) => s.busy);
  const error = useMerge((s) => s.error);
  const agentRunId = useMerge((s) => s.agentRunId);
  const running = useRun((s) => s.status === "running");
  const [pick, setPick] = useState<string | null>(null);
  if (!st) return null;
  const conflicts = st.conflicts;
  const current = conflicts.find((f) => f.path === pick) ?? conflicts[0];
  const textLeft = conflicts.some((f) => !f.resolved && !f.binary && !f.deletedIn);

  return (
    <section className="mg" aria-label={t("Merge")}>
      <header className="mg-head">
        <GitMerge size={16} aria-hidden />
        <strong>{t("Merge de {source} em {target}", { source: st.source, target: st.target })}</strong>
        <span className={`mg-chip${conflicts.length ? " is-conflict" : " is-clean"}`}>
          {conflicts.length === 0 ? t("sem conflitos: pronto para concluir") : conflicts.length === 1 ? t("1 arquivo com conflito") : t("{n} arquivos com conflito", { n: conflicts.length })}
        </span>
        <span className="muted">{st.files.length === 1 ? t("muda 1 arquivo") : t("muda {n} arquivos", { n: st.files.length })}</span>
        <span className="spacer" />
        {textLeft && (
          <button disabled={busy || running || !!agentRunId} onClick={() => void useMerge.getState().agent()} title={t("Um agente junta as duas versões; você confere antes de concluir")}>
            <Bot size={14} aria-hidden /> {agentRunId ? t("Agente resolvendo…") : t("Resolver com agente")}
          </button>
        )}
        <button disabled={busy || !!agentRunId} onClick={() => void useMerge.getState().abort()}>
          <X size={14} aria-hidden /> {t("Cancelar merge")}
        </button>
        <button className="primary" disabled={busy || conflicts.length > 0 || !!agentRunId} onClick={() => void useMerge.getState().finish()}>
          <Check size={14} aria-hidden /> {t("Concluir merge")}
        </button>
      </header>
      <p className="muted mg-hint">{t("O merge acontece numa cópia temporária: a sua pasta e a sua branch só mudam ao concluir, e dá para desfazer depois.")}</p>
      {error && <p className="field-error">{error}</p>}
      {conflicts.length > 0 && current && (
        <div className="mg-body">
          <nav className="rv-files" aria-label={t("Arquivos com conflito")}>
            {conflicts.map((f) => (
              <button key={f.path} className={`rv-file-item${f.path === current.path ? " on" : ""}`} onClick={() => setPick(f.path)} title={f.path}>
                <span className={`rv-dot-status ${f.resolved ? "is-added" : "is-deleted"}`} aria-hidden />
                <span className="rv-file-name">{f.path}</span>
                <span className="muted">{f.resolved ? t("para aprovar") : t("conflito")}</span>
              </button>
            ))}
          </nav>
          <FileEditor key={`${current.path}-${current.content.length}-${current.resolved}`} file={current} target={st.target} source={st.source} />
        </div>
      )}
    </section>
  );
}

/** Depois de concluir: o aviso com o botão de desfazer. */
export function MergeUndoBar() {
  const last = useMerge((s) => s.last);
  const busy = useMerge((s) => s.busy);
  if (!last) return null;
  return (
    <div className="mg-undo">
      <Check size={14} aria-hidden /> <span>{last.message}</span>
      <span className="spacer" />
      <button disabled={busy} onClick={() => void useMerge.getState().undo()}>
        <Undo2 size={14} aria-hidden /> {t("Desfazer o merge")}
      </button>
      <button className="icon-btn" onClick={() => useMerge.setState({ last: null })} aria-label={t("Fechar")}>
        <X size={14} />
      </button>
    </div>
  );
}
