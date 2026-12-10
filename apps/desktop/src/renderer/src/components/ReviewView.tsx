import { Check, CircleAlert, ExternalLink, GitBranch, GitPullRequest, LoaderCircle, Pencil, Search, Undo2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { Project, ReviewComment, ReviewInfo, ReviewTarget, ReviewTargets, SessionChanges as SessionChangesInfo } from "../../../shared/api";
import { fixAllRequest, fixRequest } from "../../../shared/review";
import { bridge } from "../lib/bridge";
import { numberLines } from "../lib/diffComments";
import { errorText } from "../lib/errors";
import { t } from "../lib/i18n";
import { splitPatch } from "../lib/runview";
import { useChat } from "../state/chat";
import { useUi } from "../state/ui";
import { ChangesView, type DiffAnnotate } from "./ChangesView";

// Revisar um PR do GitHub ou uma branch: escolher (O que revisar?) e, na aba Código da sessão de revisão, o diff com os
// comentários do Revisor em cada linha. Você aceita, descarta ou pede correção ao Dev; publicar no GitHub manda só os
// aceitos, como comentário (sem aprovar nem reprovar).

const SEV_LABEL = { alta: () => t("Alta"), media: () => t("Média"), baixa: () => t("Baixa") } as const;

function ago(iso?: string): string {
  if (!iso) return "";
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (!Number.isFinite(min) || min < 0) return "";
  if (min < 60) return t("há {n} min", { n: Math.max(1, min) });
  const h = Math.round(min / 60);
  if (h < 48) return t("há {n} h", { n: h });
  return t("há {n} dias", { n: Math.round(h / 24) });
}

function Ci({ ci }: { ci: ReviewTarget["ci"] }) {
  if (!ci) return null;
  if (ci === "fail")
    return (
      <span className="rv-ci fail">
        <CircleAlert size={12} aria-hidden /> {t("CI falhou")}
      </span>
    );
  if (ci === "pending")
    return (
      <span className="rv-ci">
        <LoaderCircle size={12} aria-hidden /> {t("CI rodando")}
      </span>
    );
  return (
    <span className="rv-ci">
      <Check size={12} aria-hidden /> {t("CI passou")}
    </span>
  );
}

/** "O que revisar?": PRs abertos do GitHub ou branches locais. */
export function ReviewPickDialog({ project, start }: { project: Project; start(target: ReviewTarget, tests: boolean): Promise<void> }) {
  const open = useUi((s) => s.reviewPickOpen);
  const close = () => useUi.getState().setReviewPick(false);
  const [kind, setKind] = useState<"pr" | "branch">("pr");
  const [targets, setTargets] = useState<ReviewTargets | null>(null);
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState<ReviewTarget | null>(null);
  // Rodar os testes executa o código do PR neste computador: só quando você liga, sabendo disso.
  const [tests, setTests] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setTargets(null);
    setSel(null);
    setTests(false);
    setError(null);
    bridge.review.targets(project.id).then(
      (x) => {
        if (!alive) return;
        setTargets(x);
        if (!x.prs.length && x.branches.length) setKind("branch");
      },
      (err) => alive && setError(errorText(err)),
    );
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => {
      alive = false;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, project.id]);

  const list = useMemo(() => {
    const all = (kind === "pr" ? targets?.prs : targets?.branches) ?? [];
    const q = query.trim().toLowerCase();
    return q ? all.filter((x) => `${x.number ?? ""} ${x.title} ${x.head} ${x.author ?? ""}`.toLowerCase().includes(q)) : all;
  }, [targets, kind, query]);

  if (!open) return null;
  const go = async () => {
    if (!sel) return;
    setBusy(true);
    setError(null);
    try {
      await start(sel, tests);
      close();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && close()}>
      <div className="modal rv-pick" role="dialog" aria-modal="true" aria-labelledby="rv-pick-title">
        <h2 id="rv-pick-title">{t("O que revisar?")}</h2>
        <p className="muted">{t("O Revisor lê o código e comenta linha a linha, numa cópia. Nada muda na branch; nada vai para o GitHub sem você publicar.")}</p>
        <div className="seg" role="tablist" aria-label={t("Origem")}>
          <button role="tab" aria-selected={kind === "pr"} className={kind === "pr" ? "on" : ""} onClick={() => setKind("pr")}>
            {t("Pull requests · GitHub")}
          </button>
          <button role="tab" aria-selected={kind === "branch"} className={kind === "branch" ? "on" : ""} onClick={() => setKind("branch")}>
            {t("Branches")}
          </button>
        </div>
        <label className="rv-search">
          <Search size={13} aria-hidden />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={kind === "pr" ? t("Buscar por número, título ou autor") : t("Buscar branch")} aria-label={t("Buscar")} autoFocus />
        </label>
        <div className="rv-list" role="listbox" aria-label={kind === "pr" ? t("Pull requests") : t("Branches")}>
          {!targets && !error && <p className="muted">{t("Carregando…")}</p>}
          {targets && kind === "pr" && targets.prError && (
            <p className="muted">
              {targets.prError}{" "}
              <button className="link-btn" onClick={() => useUi.getState().setGithubSetup(true)}>
                {t("Conectar o GitHub")}
              </button>
            </p>
          )}
          {targets && !list.length && !(kind === "pr" && targets.prError) && <p className="muted">{kind === "pr" ? t("Nenhum PR aberto.") : t("Nenhuma outra branch.")}</p>}
          {list.map((x) => {
            const on = sel === x;
            return (
              <button key={`${x.kind}:${x.number ?? x.head}`} role="option" aria-selected={on} className={`rv-item${on ? " on" : ""}`} onClick={() => setSel(x)} onDoubleClick={() => void go()}>
                <span className="rv-num mono">{x.kind === "pr" ? `#${x.number}` : <GitBranch size={13} aria-hidden />}</span>
                <span className="rv-item-main">
                  <strong>{x.kind === "pr" ? x.title : x.head}</strong>
                  <span className="muted">{[x.kind === "pr" ? x.author : x.title !== x.head ? x.title : "", x.files !== undefined ? (x.files === 1 ? t("1 arquivo") : t("{n} arquivos", { n: x.files })) : "", ago(x.updatedAt)].filter(Boolean).join(" · ")}</span>
                </span>
                <Ci ci={x.ci} />
              </button>
            );
          })}
        </div>
        <label className="check-row">
          <input type="checkbox" checked={tests} onChange={(e) => setTests(e.target.checked)} />
          <span>
            {t("Rodar os testes do projeto")}
            <span className="muted"> · {t("numa cópia, fora da sua pasta")}</span>
          </span>
        </label>
        {tests && <p className="rv-warn">{sel?.kind === "branch" ? t("Os testes rodam o código desta branch neste computador, com o seu usuário.") : t("Os testes rodam o código de quem abriu o PR neste computador, com o seu usuário (scripts de teste, configurações). Ligue só se você confia no autor.")}</p>}
        {error && <p className="field-error">{error}</p>}
        <div className="row modal-actions">
          <span className="spacer" />
          <button onClick={close} disabled={busy}>
            {t("Cancelar")}
          </button>
          <button className="primary" disabled={!sel || busy} onClick={() => void go()}>
            {busy ? t("Preparando a cópia…") : t("Começar revisão")}
          </button>
        </div>
      </div>
    </div>
  );
}

function CommentCard({ c, mark, fix, busy }: { c: ReviewComment; mark(id: string, s: ReviewComment["state"]): void; fix(c: ReviewComment): void; busy: boolean }) {
  return (
    <div className={`rv-comment ${c.severity}${c.state !== "open" ? " done" : ""}`}>
      <div className="rv-comment-head">
        <span className={`sev-dot ${c.severity}`} aria-hidden />
        <strong>{t("Revisor")}</strong>
        <span className="muted">{SEV_LABEL[c.severity]()}</span>
        <span className="muted mono">
          {c.path}:{c.line}
        </span>
        <span className="spacer" />
        {c.state !== "open" && (
          <>
            <span className="muted">{c.state === "accepted" ? t("aceito · vai na revisão") : t("descartado")}</span>
            <button className="icon-btn" disabled={busy} onClick={() => mark(c.id, "open")} title={t("Desfazer")} aria-label={t("Desfazer")}>
              <Undo2 size={12} />
            </button>
          </>
        )}
      </div>
      <p>{c.text}</p>
      {c.state === "open" && (
        <div className="row">
          <button disabled={busy} onClick={() => mark(c.id, "accepted")}>
            <Check size={12} aria-hidden /> {t("Aceitar")}
          </button>
          <button className="link-btn" disabled={busy} onClick={() => mark(c.id, "discarded")}>
            {t("Descartar")}
          </button>
          <button className="link-btn" disabled={busy} onClick={() => fix(c)}>
            <Pencil size={12} aria-hidden /> {t("Pedir correção ao Dev")}
          </button>
        </div>
      )}
    </div>
  );
}

/** A aba Código de uma sessão de revisão. */
export function ReviewPanel({ toDev }: { toDev(text: string): void }) {
  const current = useChat((s) => s.current);
  const busy = useChat((s) => s.busy);
  const count = useChat((s) => s.messages.length);
  const notify = useUi((s) => s.notify);
  const convId = current?.id ?? "";
  const [info, setInfo] = useState<ReviewInfo | null>(null);
  const [changes, setChanges] = useState<SessionChangesInfo | null>(null);
  const [working, setWorking] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!convId) return;
    let alive = true;
    bridge.review.get(convId).then((x) => alive && setInfo(x), () => undefined);
    bridge.chat.sessionChanges(convId).then((x) => alive && setChanges(x), () => undefined);
    return () => {
      alive = false;
    };
  }, [convId, busy, count, tick]);

  // Os testes rodam por trás: vai buscando até terminarem.
  const testsRunning = info?.tests?.ok === null && /rodando/.test(info.tests.summary);
  useEffect(() => {
    if (!testsRunning) return;
    const timer = setInterval(() => setTick((x) => x + 1), 4000);
    return () => clearInterval(timer);
  }, [testsRunning]);

  const comments = info?.comments ?? [];
  const byLine = useMemo(() => {
    const m = new Map<string, ReviewComment[]>();
    for (const c of comments) m.set(`${c.path}#${c.line}`, [...(m.get(`${c.path}#${c.line}`) ?? []), c]);
    return m;
  }, [comments]);
  // As linhas que o diff mostra: o que não estiver nelas vai para "fora do diff".
  const shown = useMemo(() => {
    const set = new Set<string>();
    for (const f of splitPatch(changes?.changes?.patch ?? "")) for (const l of numberLines(f.lines)) if (l.new !== undefined && l.kind !== "del") set.add(`${f.path}#${l.new}`);
    return set;
  }, [changes]);
  const outside = changes ? comments.filter((c) => !shown.has(`${c.path}#${c.line}`)) : [];
  const openFiles = useMemo(() => new Set(comments.map((c) => c.path)), [comments]);

  if (!current || !info) return null;
  const target = info.target;
  const accepted = comments.filter((c) => c.state === "accepted");
  const high = comments.filter((c) => c.severity === "alta").length;
  const closed = current.state !== "active";

  const mark = async (id: string, state: ReviewComment["state"]) => {
    setWorking(true);
    try {
      setInfo(await bridge.review.mark(convId, id, state));
    } catch (err) {
      notify({ kind: "error", text: errorText(err) });
    } finally {
      setWorking(false);
    }
  };
  const fix = (c: ReviewComment) => toDev(fixRequest(c));
  const publish = async () => {
    if (!window.confirm(t("Publicar {n} comentário(s) no PR #{num} do GitHub? Vai como comentário, sem aprovar nem reprovar.", { n: accepted.length, num: target.number ?? "" }))) return;
    setWorking(true);
    try {
      const r = await bridge.review.publish(convId);
      notify({ kind: "info", text: r.outside ? t("Revisão publicada: {inline} nas linhas e {outside} no texto (fora do diff).", { inline: r.inline, outside: r.outside }) : t("Revisão publicada com {n} comentário(s).", { n: r.inline }) });
      setTick((x) => x + 1);
    } catch (err) {
      notify({ kind: "error", text: errorText(err) });
    } finally {
      setWorking(false);
    }
  };
  const annotate: DiffAnnotate = (path, l) => {
    if (l.kind === "del" || l.new === undefined) return null;
    const list = byLine.get(`${path}#${l.new}`);
    return list?.map((c) => <CommentCard key={c.id} c={c} mark={(id, s) => void mark(id, s)} fix={fix} busy={working || closed} />);
  };

  return (
    <section className="sess-page rv" aria-label={t("Revisão")}>
      <header className="rv-head">
        {target.kind === "pr" ? <GitPullRequest size={17} aria-hidden /> : <GitBranch size={17} aria-hidden />}
        <div className="rv-title">
          <strong>{target.kind === "pr" ? `PR #${target.number} · ${target.title}` : target.head}</strong>
          <span className="muted">
            <span className="mono">{target.head}</span> → <span className="mono">{target.base}</span>
            {changes?.changes && (
              <>
                {" "}
                · {changes.changes.files.length === 1 ? t("1 arquivo") : t("{n} arquivos", { n: changes.changes.files.length })} · <span className="add">+{changes.changes.additions}</span> <span className="del">−{changes.changes.deletions}</span>
              </>
            )}
          </span>
        </div>
        {target.url && (
          <a className="link-btn" href={target.url} target="_blank" rel="noreferrer">
            <ExternalLink size={12} aria-hidden /> {t("Abrir no GitHub")}
          </a>
        )}
        {accepted.length > 1 && (
          <button disabled={working || closed} onClick={() => toDev(fixAllRequest(accepted))} title={t("Um pedido só ao Dev, com todos os comentários aceitos")}>
            <Pencil size={12} aria-hidden /> {t("Corrigir os aceitos ({n})", { n: accepted.length })}
          </button>
        )}
        {target.kind === "pr" && (
          <button className="primary" disabled={!accepted.length || working || closed} onClick={() => void publish()} title={accepted.length ? undefined : t("Aceite os comentários que devem ir para o GitHub")}>
            {t("Publicar revisão ({n})…", { n: accepted.length })}
          </button>
        )}
      </header>
      <div className="rv-stats">
        <span>{comments.length === 1 ? t("1 comentário do Revisor") : t("{n} comentários do Revisor", { n: comments.length })}</span>
        {high > 0 && (
          <span>
            <span className="sev-dot alta" aria-hidden /> {high === 1 ? t("1 alto") : t("{n} altos", { n: high })}
          </span>
        )}
        <span>{t("{n} aceitos", { n: accepted.length })}</span>
        <span>{t("{n} descartados", { n: comments.filter((c) => c.state === "discarded").length })}</span>
        {info.tests && <span className={info.tests.ok === false ? "rv-fail" : undefined}>{info.tests.summary}</span>}
        {info.publishedUrl && (
          <a href={info.publishedUrl} target="_blank" rel="noreferrer">
            {t("publicada {when}", { when: ago(info.publishedAt) })}
          </a>
        )}
        <span className="spacer" />
        <span className="muted">{t("Só leitura: nada muda na branch revisada")}</span>
      </div>
      {!comments.length && <p className="team-hint">{busy ? t("O Revisor está lendo o que mudou…") : t("Ainda sem comentários. Os do Revisor aparecem aqui, em cada linha.")}</p>}
      {outside.length > 0 && (
        <div className="rv-outside">
          <span className="muted">{t("Fora das linhas do diff")}</span>
          {outside.map((c) => (
            <CommentCard key={c.id} c={c} mark={(id, s) => void mark(id, s)} fix={fix} busy={working || closed} />
          ))}
        </div>
      )}
      {changes?.changes && <ChangesView changes={changes.changes} annotate={annotate} openFiles={openFiles} startOpen />}
    </section>
  );
}

