import { useMemo, useState } from "react";
import type { NodeChanges } from "@malha/engine/types";
import { t } from "../lib/i18n";
import { classifyDiffLine, splitPatch, type DiffFile } from "../lib/runview";

const MAX_LINES_PER_FILE = 600;

function FileDiff({ file, diff }: { file: NodeChanges["files"][number]; diff: DiffFile | undefined }) {
  // O conteúdo só entra no DOM quando o arquivo é aberto: diffs grandes não pesam na tela.
  const [open, setOpen] = useState(false);
  const lines = diff?.lines ?? [];
  const shown = lines.slice(0, MAX_LINES_PER_FILE);

  return (
    <div className="filediff">
      <button className="filediff-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="caret">{open ? "▾" : "▸"}</span>
        <span className="filediff-path" title={file.path}>
          {file.path}
        </span>
        {file.binary ? (
          <span className="muted">{t("binário")}</span>
        ) : (
          <span className="filediff-stat">
            <span className="add">+{file.additions}</span> <span className="del">−{file.deletions}</span>
          </span>
        )}
      </button>
      {open && (
        <div className="diff" role="region" aria-label={t("Diferenças em {path}", { path: file.path })}>
          {file.binary || !diff ? (
            <div className="diffline meta">{file.binary ? t("Arquivo binário: sem diff em texto.") : t("Diff indisponível (cortado).")}</div>
          ) : (
            shown.map((l, i) => (
              <div key={i} className={`diffline ${classifyDiffLine(l)}`}>
                {l || " "}
              </div>
            ))
          )}
          {lines.length > shown.length && <div className="diffline meta">… {t("{n} linhas ocultas", { n: lines.length - shown.length })}</div>}
        </div>
      )}
    </div>
  );
}

export function ChangesView({ changes }: { changes: NodeChanges }) {
  const diffs = useMemo(() => splitPatch(changes.patch), [changes.patch]);
  return (
    <div className="changes">
      <div className="changes-summary">
        {t("{n} arquivo(s) alterado(s)", { n: changes.files.length })} · <span className="add">+{changes.additions}</span> <span className="del">−{changes.deletions}</span>
      </div>
      {changes.files.map((f) => (
        <FileDiff key={f.path} file={f} diff={diffs.find((d) => d.path === f.path)} />
      ))}
      {changes.truncated && <p className="note">{t("O diff era grande demais e foi cortado; alguns arquivos podem estar sem conteúdo.")}</p>}
    </div>
  );
}
