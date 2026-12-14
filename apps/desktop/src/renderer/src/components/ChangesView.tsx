import { ChevronDown, ChevronRight, MessageSquarePlus, X } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { create } from "zustand";
import type { NodeChanges } from "@malha/engine/types";
import { anchorOf, numberLines, type DiffComment, type NumberedLine } from "../lib/diffComments";
import { diffRows } from "../lib/diffView";
import { t } from "../lib/i18n";
import { splitPatch, type DiffFile } from "../lib/runview";
import { highlightLine, highlightLines, langOf, type HlState, type Token } from "../lib/highlight";

const MAX_LINES_PER_FILE = 600;

/** Comentar linhas do diff (a revisão que volta ao time). Sem isto, o diff é só leitura. */
export interface DiffReview {
  comments: DiffComment[];
  add(c: Omit<DiffComment, "id">): void;
  remove(id: string): void;
}

function CommentBox({ onSave, onCancel }: { onSave(text: string): void; onCancel(): void }) {
  const [text, setText] = useState("");
  const save = () => text.trim() && onSave(text.trim());
  return (
    <div className="diff-comment-box">
      <textarea
        autoFocus
        rows={2}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            save();
          }
          if (e.key === "Escape") onCancel();
        }}
        placeholder={t("O que mudar aqui? (Enter salva · Shift+Enter quebra a linha · Esc cancela)")}
        aria-label={t("Comentário nesta linha")}
      />
      <div className="row">
        <button className="primary" disabled={!text.trim()} onClick={save}>
          {t("Comentar")}
        </button>
        <button onClick={onCancel}>{t("Cancelar")}</button>
      </div>
    </div>
  );
}

/** Os arquivos marcados como vistos, pela assinatura do diff: se o arquivo mudar de novo, volta a não visto. */
const useSeen = create<{ seen: Record<string, true>; toggle(key: string): void }>((set) => ({
  seen: {},
  toggle: (key) =>
    set((s) => {
      const seen = { ...s.seen };
      if (seen[key]) delete seen[key];
      else seen[key] = true;
      return { seen };
    }),
}));

function signature(path: string, lines: readonly string[]): string {
  let h = 0;
  for (const l of lines) for (let i = 0; i < l.length; i++) h = (Math.imul(h, 31) + l.charCodeAt(i)) | 0;
  return `${path}#${lines.length}#${h}`;
}

/** As cores da linguagem em cada linha do diff: o lado antigo e o novo seguem cada um o seu comentário de bloco. */
function colorDiff(path: string, lines: readonly NumberedLine[]): (Token[] | null)[] | null {
  const lang = langOf(path);
  if (!lang) return null;
  let before: HlState = null;
  let after: HlState = null;
  return lines.map((l) => {
    if (l.kind !== "add" && l.kind !== "del" && l.kind !== "ctx") {
      before = after = null;
      return null;
    }
    const r = highlightLine(lang, l.text.slice(1), l.kind === "del" ? before : after);
    if (l.kind !== "add") before = r.state;
    if (l.kind !== "del") after = r.state;
    return r.tokens;
  });
}

/** Código já em pedaços coloridos. */
export function Code({ tokens }: { tokens: readonly Token[] }) {
  if (!tokens.length) return <> </>;
  return (
    <>
      {tokens.map((tk, k) =>
        tk.kind ? (
          <span key={k} className={`hl-${tk.kind}`}>
            {tk.text}
          </span>
        ) : (
          tk.text
        ),
      )}
    </>
  );
}

/** Algo a mais embaixo de uma linha do diff (os comentários do Revisor, numa revisão). */
export type DiffAnnotate = (path: string, line: NumberedLine) => ReactNode;

function FileDiff({ file, diff, review, startOpen, annotate }: { file: NodeChanges["files"][number]; diff: DiffFile | undefined; review?: DiffReview; startOpen?: boolean; annotate?: DiffAnnotate }) {
  const key = useMemo(() => signature(file.path, diff?.lines ?? [String(file.additions), String(file.deletions)]), [file, diff]);
  const seen = useSeen((s) => !!s.seen[key]);
  // O conteúdo só entra no DOM quando o arquivo é aberto: diffs grandes não pesam na tela.
  const [open, setOpen] = useState(!!startOpen && !seen);
  const [editing, setEditing] = useState<number | null>(null);
  const [unfolded, setUnfolded] = useState<ReadonlySet<number>>(new Set());
  const lines = useMemo(() => numberLines(diff?.lines ?? []), [diff]);
  const rows = useMemo(() => diffRows(lines.slice(0, MAX_LINES_PER_FILE)), [lines]);
  const mine = review?.comments.filter((c) => c.path === file.path) ?? [];
  const colored = useMemo(() => (open ? colorDiff(file.path, lines.slice(0, MAX_LINES_PER_FILE)) : null), [open, file.path, lines]);

  const line = (l: NumberedLine, i: number) => {
    const at = review ? anchorOf(l) : null;
    const notes = at ? mine.filter((c) => c.line === at.line && c.side === at.side) : [];
    return (
      <div key={i}>
        <div className={`diffline ${l.kind}`}>
          <span className="dl-gutter">
            <span className="dl-num">{l.new ?? l.old ?? ""}</span>
            {at && (
              <button className="dl-add" onClick={() => setEditing(editing === i ? null : i)} title={t("Comentar esta linha")} aria-label={t("Comentar a linha {n}", { n: at.line })}>
                <MessageSquarePlus size={12} />
              </button>
            )}
          </span>
          <span className="dl-sign" aria-hidden>
            {l.kind === "add" ? "+" : l.kind === "del" ? "-" : ""}
          </span>
          <span className="dl-text">{colored?.[i] ? <Code tokens={colored[i]} /> : (l.kind === "add" || l.kind === "del" || l.kind === "ctx" ? l.text.slice(1) : l.text) || " "}</span>
        </div>
        {notes.map((c) => (
          <div key={c.id} className="diff-comment">
            <span className="diff-comment-who">{t("Você · linha {n}", { n: c.line })}</span>
            <span>{c.text}</span>
            <button className="icon-btn" onClick={() => review!.remove(c.id)} title={t("Apagar comentário")} aria-label={t("Apagar comentário")}>
              <X size={12} />
            </button>
          </div>
        ))}
        {annotate?.(file.path, l)}
        {review && at && editing === i && (
          <CommentBox
            onCancel={() => setEditing(null)}
            onSave={(text) => {
              review.add({ path: file.path, line: at.line, side: at.side, code: l.text, text });
              setEditing(null);
            }}
          />
        )}
      </div>
    );
  };

  return (
    <div className={`filediff${seen ? " seen" : ""}${open ? " open" : ""}`}>
      <div className="filediff-head">
        <button className="filediff-toggle" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <ChevronRight size={13} className="caret" aria-hidden />
          <span className="filediff-path" title={file.path}>
            {file.path}
          </span>
          {mine.length > 0 && <span className="filediff-notes">{mine.length === 1 ? t("1 comentário") : t("{n} comentários", { n: mine.length })}</span>}
          {file.binary ? (
            <span className="muted">{t("binário")}</span>
          ) : (
            <span className="filediff-stat">
              <span className="add">+{file.additions}</span> <span className="del">−{file.deletions}</span>
            </span>
          )}
        </button>
        <label className="filediff-seen" title={t("Marque quando terminar de conferir: o arquivo se fecha. Se ele mudar de novo, volta a não visto.")}>
          <input
            type="checkbox"
            checked={seen}
            onChange={() => {
              useSeen.getState().toggle(key);
              setOpen(seen);
            }}
          />
          {t("Visto")}
        </label>
      </div>
      {open && (
        <div className={`diff${review ? " reviewable" : ""}`} role="region" aria-label={t("Diferenças em {path}", { path: file.path })}>
          {file.binary || !diff ? (
            <div className="diffline meta">{file.binary ? t("Arquivo binário: sem diff em texto.") : t("Diff indisponível (cortado).")}</div>
          ) : (
            rows.map((r, k) => {
              if (r.kind === "line") return line(r.line, r.index);
              if (r.kind === "gap")
                return (
                  <div key={`g${k}`} className="diff-fold static">
                    {r.count === 1 ? t("1 linha sem mudança") : t("{n} linhas sem mudança", { n: r.count })}
                  </div>
                );
              if (unfolded.has(r.id)) return r.rows.map((x) => line(x.line, x.index));
              return (
                <button key={`f${r.id}`} className="diff-fold" onClick={() => setUnfolded((u) => new Set(u).add(r.id))} title={t("Mostrar estas linhas")}>
                  <ChevronDown size={12} aria-hidden /> {t("{n} linhas sem mudança", { n: r.rows.length })}
                </button>
              );
            })
          )}
          {lines.length > MAX_LINES_PER_FILE && <div className="diffline meta">… {t("{n} linhas ocultas", { n: lines.length - MAX_LINES_PER_FILE })}</div>}
        </div>
      )}
    </div>
  );
}

export function ChangesView({ changes, review, startOpen, annotate, openFiles }: { changes: NodeChanges; review?: DiffReview; startOpen?: boolean; annotate?: DiffAnnotate; openFiles?: ReadonlySet<string> }) {
  const diffs = useMemo(() => splitPatch(changes.patch), [changes.patch]);
  return (
    <div className="changes">
      <div className="changes-summary">
        <span className="add">+{changes.additions}</span>
        <span className="del">−{changes.deletions}</span>
        <span className="changes-count">{changes.files.length === 1 ? t("1 arquivo") : t("{n} arquivos", { n: changes.files.length })}</span>
        {changes.files.some((f) => langOf(f.path)) && (
          <span className="diff-legend" aria-hidden>
            <span className="hl-kw">{t("palavra-chave")}</span>
            <span className="hl-type">{t("tipo")}</span>
            <span className="hl-fn">{t("função")}</span>
            <span className="hl-str">{t("texto")}</span>
            <span className="hl-com">{t("comentário")}</span>
          </span>
        )}
      </div>
      {changes.files.map((f) => (
        <FileDiff key={f.path} file={f} diff={diffs.find((d) => d.path === f.path)} review={review} startOpen={(startOpen && changes.files.length <= 3) || openFiles?.has(f.path)} annotate={annotate} />
      ))}
      {changes.truncated && <p className="note">{t("O diff era grande demais e foi cortado; alguns arquivos podem estar sem conteúdo.")}</p>}
    </div>
  );
}
