import { Check, GitMerge, MessageSquare } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ConflictFile } from "../../../shared/api";
import { highlightLines, langOf } from "../lib/highlight";
import { t } from "../lib/i18n";
import { useChat } from "../state/chat";
import { conflictBlocks, useConflicts } from "../state/conflicts";
import { Code } from "./ChangesView";

// Juntar parou em conflito: você escolhe bloco a bloco o que fica (o da sua branch, o da sessão, os dois ou um texto
// seu). O Dev só entra quando você pergunta. Nada vai para a sua branch antes de concluir e de as conferências passarem.

const clean = (lines: string[]) => lines.map((l) => l.replace(/\r$/, ""));

function Side({ title, sub, lines, accent, path }: { title: string; sub: string; lines: string[]; accent?: boolean; path: string }) {
  const colored = useMemo(() => highlightLines(langOf(path), clean(lines)), [path, lines]);
  return (
    <div className={`cf-side${accent ? " accent" : ""}`}>
      <div className="cf-side-head">
        <strong>{title}</strong>
        <span className="muted">{sub}</span>
      </div>
      <pre className="cf-code">
        {lines.length
          ? colored.map((tokens, k) => (
              <span key={k}>
                <Code tokens={tokens} />
                {k < colored.length - 1 ? "\n" : ""}
              </span>
            ))
          : t("(vazio: este lado apagou estas linhas)")}
      </pre>
    </div>
  );
}

function Block({ file, index, n, total, target, lead, ask, busy }: { file: ConflictFile; index: number; n: number; total: number; target: string; lead: string; ask: (text: string) => void; busy: boolean }) {
  const seg = file.segments[index];
  const decided = useConflicts((s) => s.decisions[file.path]?.[index]);
  const [draft, setDraft] = useState("");
  useEffect(() => {
    if (seg?.kind === "conflict") setDraft(clean(seg.theirs).join("\n"));
  }, [seg]);
  if (!seg || seg.kind !== "conflict") return null;
  const decide = (lines: string[]) => void useConflicts.getState().decide(file.path, index, clean(lines));
  if (decided) {
    return (
      <div className="cf-done">
        <Check size={13} aria-hidden />
        <span>{t("Bloco {n} de {total} decidido", { n, total })}</span>
        <span className="spacer" />
        <button className="link-btn" disabled={busy} onClick={() => useConflicts.getState().undecide(file.path, index)}>
          {t("mudar")}
        </button>
      </div>
    );
  }
  const askDev = () =>
    ask(
      t("Ao juntar esta sessão em {target}, o arquivo {path} bateu. Explique em poucas linhas o que cada lado quis fazer e sugira o resultado num bloco de código. Não edite arquivos.", { target, path: file.path }) +
        `\n\n${t("Na {target}:", { target })}\n\`\`\`\n${clean(seg.ours).join("\n")}\n\`\`\`\n${t("Nesta sessão:")}\n\`\`\`\n${clean(seg.theirs).join("\n")}\n\`\`\``,
    );
  return (
    <div className="cf-block">
      <div className="cf-block-head">
        <strong>{t("Bloco {n} de {total}", { n, total })}</strong>
        <span className="muted">{t("os dois lados mudaram as mesmas linhas")}</span>
      </div>
      <div className="cf-sides">
        <Side title={t("Na {target}", { target })} sub={t("a sua branch")} lines={seg.ours} path={file.path} />
        <Side title={t("Nesta sessão")} sub={t("o que o time fez")} lines={seg.theirs} path={file.path} />
      </div>
      <label className="cf-result">
        <span className="cf-side-head">
          <strong>{t("Resultado")}</strong>
          <span className="muted">{t("editável: é o que vai para a {target}", { target })}</span>
        </span>
        <textarea className="cf-code" value={draft} onChange={(e) => setDraft(e.target.value)} rows={Math.min(16, Math.max(3, draft.split("\n").length + 1))} spellCheck={false} />
      </label>
      <div className="row cf-actions">
        <button disabled={busy} onClick={() => decide(seg.ours)}>
          {t("Ficar com o da {target}", { target })}
        </button>
        <button disabled={busy} onClick={() => decide(seg.theirs)}>
          {t("Ficar com o desta sessão")}
        </button>
        <button disabled={busy} onClick={() => decide([...seg.ours, ...seg.theirs])}>
          {t("Os dois")}
        </button>
        <span className="spacer" />
        <button className="link-btn" disabled={busy} onClick={askDev} title={t("{name} explica cada lado e sugere um resultado na conversa", { name: lead })}>
          <MessageSquare size={12} aria-hidden /> {t("Perguntar a {name}", { name: lead })}
        </button>
        <button className="primary" disabled={busy} onClick={() => decide(draft.split("\n"))}>
          {t("Usar o resultado")}
        </button>
      </div>
    </div>
  );
}

function FilePane({ file, target, lead, ask, busy }: { file: ConflictFile; target: string; lead: string; ask: (text: string) => void; busy: boolean }) {
  const blocks = conflictBlocks(file);
  if (file.binary || file.deletedIn) {
    return (
      <div className="cf-block">
        <p>
          {file.binary
            ? t("Arquivo binário: escolha uma das versões inteiras.")
            : file.deletedIn === "ours"
              ? t("A {target} apagou este arquivo e a sessão mudou. Fica qual?", { target })
              : t("A sessão apagou este arquivo e a {target} mudou. Fica qual?", { target })}
        </p>
        <div className="row">
          <button disabled={busy} onClick={() => void useConflicts.getState().take(file.path, "ours")}>
            {t("Ficar com o da {target}", { target })}
          </button>
          <button disabled={busy} onClick={() => void useConflicts.getState().take(file.path, "theirs")}>
            {t("Ficar com o desta sessão")}
          </button>
        </div>
      </div>
    );
  }
  if (file.resolved) {
    return (
      <div className="cf-done">
        <Check size={13} aria-hidden /> <span>{t("Resolvido.")}</span>
      </div>
    );
  }
  return (
    <>
      {blocks.map((b, i) => (
        <Block key={`${file.path}#${b}`} file={file} index={b} n={i + 1} total={blocks.length} target={target} lead={lead} ask={ask} busy={busy} />
      ))}
    </>
  );
}

export function ConflictsView({ lead, ask }: { lead: string; ask: (text: string) => void }) {
  const merge = useConflicts((s) => s.merge);
  const busy = useConflicts((s) => s.busy);
  const failed = useConflicts((s) => s.failed);
  const decisions = useConflicts((s) => s.decisions);
  const [sel, setSel] = useState<string | null>(null);
  const files = merge?.files ?? [];
  const file = files.find((f) => f.path === sel) ?? files.find((f) => !f.resolved) ?? files[0];
  const counts = useMemo(() => {
    let total = 0;
    let done = 0;
    for (const f of files) {
      const blocks = f.binary || f.deletedIn ? [0] : conflictBlocks(f);
      total += Math.max(1, blocks.length);
      done += f.resolved ? Math.max(1, blocks.length) : blocks.filter((b) => decisions[f.path]?.[b]).length;
    }
    return { total, done };
  }, [files, decisions]);
  if (!merge) return null;
  const failedChecks = failed?.checks;
  const left = files.filter((f) => !f.resolved || f.binary || f.deletedIn).length;
  const finish = async (force: boolean) => {
    if (!(await useConflicts.getState().finish(force))) return;
    useChat.setState((s) => ({
      current: s.current ? { ...s.current, state: "integrated" } : null,
      conversations: s.conversations.map((c) => (c.id === s.current?.id ? { ...c, state: "integrated" } : c)),
    }));
  };
  const abort = () => {
    if (window.confirm(t("Desistir de juntar agora? A sua branch e a sessão ficam como estavam."))) void useConflicts.getState().abort();
  };
  return (
    <section className="cf" aria-label={t("Conflitos")}>
      <header className="cf-head">
        <GitMerge size={17} aria-hidden className="cf-icon" />
        <div className="cf-title">
          <strong>{left === 1 ? t("Juntar parou: 1 arquivo em conflito") : t("Juntar parou: {n} arquivos em conflito", { n: left })}</strong>
          <span className="muted">
            {t("Esta sessão ({source}) → {target}. A {target} ainda não mudou: nada é gravado lá até você concluir.", { source: merge.source, target: merge.target })}
          </span>
        </div>
        <button onClick={abort} disabled={busy}>
          {t("Desistir do juntar")}
        </button>
      </header>
      <div className="cf-body">
        <nav className="cf-files" aria-label={t("Arquivos em conflito")}>
          <span className="cf-files-title">{t("Arquivos")}</span>
          {files.map((f) => {
            const blocks = conflictBlocks(f);
            const done = f.resolved ? blocks.length : blocks.filter((b) => decisions[f.path]?.[b]).length;
            const ok = f.resolved && !f.binary && !f.deletedIn;
            return (
              <button key={f.path} className={`cf-file${f === file ? " on" : ""}`} onClick={() => setSel(f.path)} aria-current={f === file}>
                {ok ? <Check size={12} aria-hidden className="cf-ok" /> : <span className="cf-dot" aria-hidden />}
                <span className="cf-file-name">
                  <span className="mono">{f.path}</span>
                  <span className="muted">
                    {ok
                      ? t("resolvido")
                      : f.binary || f.deletedIn
                        ? t("escolher uma versão")
                        : blocks.length === 1
                          ? t("1 bloco")
                          : t("{n} blocos · {done} decididos", { n: blocks.length, done })}
                  </span>
                </span>
              </button>
            );
          })}
        </nav>
        <div className="cf-main">{file && <FilePane key={file.path} file={file} target={merge.target} lead={lead} ask={ask} busy={busy} />}</div>
      </div>
      {failedChecks && (
        <div className="cf-failed" role="alert">
          <strong>{failed?.message}</strong>
          {failedChecks
            .filter((c) => c.ok === false)
            .map((c) => (
              <span key={c.kind} className="muted">
                {c.command}: {(c.problems ?? []).slice(0, 3).join(" · ")}
              </span>
            ))}
          <div className="row">
            <button onClick={() => ask(t("A junção desta sessão com a {target} não passou nas conferências. Explique o que quebrou e como resolver:", { target: merge.target }) + `\n\n${failedChecks.map((c) => `${c.command}: ${(c.problems ?? []).join("\n")}`).join("\n\n")}`)}>
              {t("Perguntar a {name}", { name: lead })}
            </button>
            <button className="danger" disabled={busy} onClick={() => window.confirm(t("Gravar na {target} mesmo com a conferência falhando?", { target: merge.target })) && void finish(true)}>
              {t("Concluir mesmo assim")}
            </button>
          </div>
        </div>
      )}
      <footer className="cf-foot">
        <span className="muted">{t("{done} de {total} decididos · ao concluir, tipos e testes rodam antes de gravar na {target}", { done: counts.done, total: counts.total, target: merge.target })}</span>
        <span className="spacer" />
        <button className="primary" disabled={busy || left > 0} onClick={() => void finish(false)}>
          {busy ? t("Conferindo…") : t("Concluir o juntar")}
        </button>
      </footer>
    </section>
  );
}

/** Mantém o painel de conflitos na sessão certa (troca de sessão = mostra os dela, se houver). */
export function useConflictsOf(conversationId: string | null): boolean {
  useEffect(() => {
    void useConflicts.getState().load(conversationId);
  }, [conversationId]);
  return useConflicts((s) => s.merge !== null && s.conversationId === conversationId);
}
