import { MessageSquarePlus, X } from "lucide-react";
import { useMemo, useState } from "react";
import type { NodeChanges } from "@malha/engine/types";
import { anchorOf, numberLines, type DiffComment } from "../lib/diffComments";
import { t } from "../lib/i18n";
import { splitPatch, type DiffFile } from "../lib/runview";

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

function FileDiff({ file, diff, review, startOpen }: { file: NodeChanges["files"][number]; diff: DiffFile | undefined; review?: DiffReview; startOpen?: boolean }) {
  // O conteúdo só entra no DOM quando o arquivo é aberto: diffs grandes não pesam na tela.
  const [open, setOpen] = useState(!!startOpen);
  const [editing, setEditing] = useState<number | null>(null);
  const lines = useMemo(() => numberLines(diff?.lines ?? []), [diff]);
  const shown = lines.slice(0, MAX_LINES_PER_FILE);
  const mine = review?.comments.filter((c) => c.path === file.path) ?? [];

  return (
    <div className="filediff">
      <button className="filediff-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="caret">{open ? "▾" : "▸"}</span>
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
      {open && (
        <div className={`diff${review ? " reviewable" : ""}`} role="region" aria-label={t("Diferenças em {path}", { path: file.path })}>
          {file.binary || !diff ? (
            <div className="diffline meta">{file.binary ? t("Arquivo binário: sem diff em texto.") : t("Diff indisponível (cortado).")}</div>
          ) : (
            shown.map((l, i) => {
              const at = review ? anchorOf(l) : null;
              const notes = at ? mine.filter((c) => c.line === at.line && c.side === at.side) : [];
              return (
                <div key={i}>
                  <div className={`diffline ${l.kind}`}>
                    {review && (
                      <span className="dl-gutter">
                        <span className="dl-num">{l.old ?? ""}</span>
                        <span className="dl-num">{l.new ?? ""}</span>
                        {at && (
                          <button className="dl-add" onClick={() => setEditing(editing === i ? null : i)} title={t("Comentar esta linha")} aria-label={t("Comentar a linha {n}", { n: at.line })}>
                            <MessageSquarePlus size={12} />
                          </button>
                        )}
                      </span>
                    )}
                    {l.text || " "}
                  </div>
                  {notes.map((c) => (
                    <div key={c.id} className="diff-comment">
                      <span>{c.text}</span>
                      <button className="icon-btn" onClick={() => review!.remove(c.id)} title={t("Apagar comentário")} aria-label={t("Apagar comentário")}>
                        <X size={12} />
                      </button>
                    </div>
                  ))}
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
            })
          )}
          {lines.length > shown.length && <div className="diffline meta">… {t("{n} linhas ocultas", { n: lines.length - shown.length })}</div>}
        </div>
      )}
    </div>
  );
}

export function ChangesView({ changes, review, startOpen }: { changes: NodeChanges; review?: DiffReview; startOpen?: boolean }) {
  const diffs = useMemo(() => splitPatch(changes.patch), [changes.patch]);
  return (
    <div className="changes">
      <div className="changes-summary">
        {t("{n} arquivo(s) alterado(s)", { n: changes.files.length })} · <span className="add">+{changes.additions}</span> <span className="del">−{changes.deletions}</span>
      </div>
      {changes.files.map((f) => (
        <FileDiff key={f.path} file={f} diff={diffs.find((d) => d.path === f.path)} review={review} startOpen={startOpen && changes.files.length <= 3} />
      ))}
      {changes.truncated && <p className="note">{t("O diff era grande demais e foi cortado; alguns arquivos podem estar sem conteúdo.")}</p>}
    </div>
  );
}
