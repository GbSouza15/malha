import type { ReviewAuthor, ReviewFile, ReviewHunk, ReviewLine } from "@malha/engine/types";
import { Bot, Check, Columns2, FolderOpen, GitBranch, GitMerge, MessageSquare, RefreshCw, Rows2, Undo2, X, GitPullRequest, Send } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { GitHubState, ReviewData } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { langOf, mergeTokens, tokenize, type Token } from "../lib/highlight";
import { intlLocale, t } from "../lib/i18n";
import { loadPref, savePref } from "../lib/prefs";
import { wordDiff, type Piece } from "../lib/wordDiff";
import { useAgents } from "../state/agents";
import { agentOfHunk, excerptOf, useReview } from "../state/review";
import { rememberLesson, reviewLessonKey } from "../state/lessons";
import { hunkAnchor, placeComment } from "../../../shared/prReview";
import type { PullRequest, ReviewEvent } from "../../../shared/api";
import { useUi } from "../state/ui";
import { AgentAvatar } from "./cosmos/AgentAvatar";
import { MergePanel, MergeUndoBar } from "./MergePanel";
import { prBody } from "../lib/prBody";
import { useMerge } from "../state/merge";
import { currentProject, inCurrentProject } from "../state/projects";
import { errorText } from "../lib/errors";

// Revisão de código: o que os agentes (e as pessoas do time) mudaram, arquivo por arquivo e trecho por trecho.
// Verde é o que entrou, vermelho o que saiu; cada trecho diz quem fez. No trabalho de uma run dá para rejeitar um
// trecho (vira um commit seu na branch da run) ou comentar e pedir ao agente que ajuste.

const PALETTE = ["#4f86f0", "#3fb76a", "#e8893a", "#c965dc", "#e0b23a", "#5fc7e0", "#e0556a", "#8b7cf6"];
const keyOf = (a: ReviewAuthor) => (a.kind === "agent" ? `agent:${a.name}` : `person:${a.email.toLowerCase()}`);
function colorOf(a: ReviewAuthor): string {
  let h = 0;
  for (const ch of keyOf(a)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length]!;
}
const initials = (name: string) =>
  name
    .split(/[\s._@-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

function AuthorChip({ author, compact }: { author: ReviewAuthor; compact?: boolean }) {
  const agents = useAgents((s) => s.agents);
  const color = colorOf(author);
  if (author.kind === "agent") {
    const saved = agents.find((a) => a.name === author.name);
    return (
      <span className="rv-author" title={t("Agente {name}, etapa {step}", { name: author.name, step: author.step })}>
        {saved ? (
          <AgentAvatar icon={saved.icon} size={18} />
        ) : (
          <span className="rv-face" style={{ background: color }}>
            <Bot size={11} aria-hidden />
          </span>
        )}
        <span>{author.name}</span>
        {!compact && author.step && <span className="muted">· {t("etapa {step}", { step: author.step })}</span>}
      </span>
    );
  }
  return (
    <span className="rv-author" title={`${author.name} <${author.email}>`}>
      <span className="rv-face" style={{ background: color }}>
        {initials(author.name)}
      </span>
      <span>{author.you ? t("Você") : author.name}</span>
      {!compact && !author.you && <span className="muted">· {t("pessoa do time")}</span>}
    </span>
  );
}

/** As linhas de um trecho com o destaque palavra a palavra entre cada removida e a adicionada que a substituiu. */
function usePieces(lines: ReviewLine[]): Map<number, Piece[]> {
  return useMemo(() => {
    const out = new Map<number, Piece[]>();
    for (let i = 0; i < lines.length; ) {
      if (lines[i]!.kind !== "del") {
        i++;
        continue;
      }
      const dels: number[] = [];
      while (i < lines.length && lines[i]!.kind === "del") dels.push(i++);
      const adds: number[] = [];
      while (i < lines.length && lines[i]!.kind === "add") adds.push(i++);
      for (let k = 0; k < Math.min(dels.length, adds.length); k++) {
        const d = wordDiff(lines[dels[k]!]!.text, lines[adds[k]!]!.text);
        out.set(dels[k]!, d.before);
        out.set(adds[k]!, d.after);
      }
    }
    return out;
  }, [lines]);
}

/** As cores do código de um trecho: a versão antiga (contexto + removidas) e a nova (contexto + adicionadas), cada uma contínua. */
function useTokens(path: string, lines: ReviewLine[]): Map<number, Token[]> | null {
  const [map, setMap] = useState<Map<number, Token[]> | null>(null);
  useEffect(() => {
    const lang = langOf(path);
    if (!lang) return;
    let alive = true;
    const oldIdx: number[] = [];
    const newIdx: number[] = [];
    lines.forEach((l, i) => {
      if (l.kind !== "add") oldIdx.push(i);
      if (l.kind !== "del") newIdx.push(i);
    });
    Promise.all([tokenize(oldIdx.map((i) => lines[i]!.text), lang), tokenize(newIdx.map((i) => lines[i]!.text), lang)])
      .then(([a, b]) => {
        if (!alive) return;
        const m = new Map<number, Token[]>();
        oldIdx.forEach((i, k) => m.set(i, a[k] ?? []));
        newIdx.forEach((i, k) => m.set(i, b[k] ?? []));
        setMap(m);
      })
      .catch(() => undefined); // sem cor, mas o diff continua
    return () => {
      alive = false;
    };
  }, [path, lines]);
  return map;
}

function Code({ line, pieces, tokens }: { line: ReviewLine; pieces?: Piece[]; tokens?: Token[] }) {
  if (tokens && tokens.map((x) => x.text).join("") === line.text) {
    const parts = pieces ? mergeTokens(tokens, pieces) : tokens.map((x) => ({ ...x, changed: false }));
    return (
      <code>
        {parts.length === 0
          ? " "
          : parts.map((p, i) =>
              p.changed ? (
                <mark key={i} style={p.color ? { color: p.color } : undefined}>
                  {p.text}
                </mark>
              ) : (
                <span key={i} style={p.color ? { color: p.color } : undefined}>
                  {p.text}
                </span>
              ),
            )}
      </code>
    );
  }
  if (!pieces) return <code>{line.text || " "}</code>;
  return <code>{pieces.map((p, i) => (p.changed ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}</code>;
}

function LineRow({ line, pieces, tokens, data }: { line: ReviewLine; pieces?: Piece[]; tokens?: Token[]; data: ReviewData }) {
  const who = line.commit ? data.review.commits[line.commit]?.author : undefined;
  const label = who ? (who.kind === "agent" ? who.name : who.you ? t("Você") : who.name) : undefined;
  return (
    <div className={`rv-line is-${line.kind}`} style={who ? ({ "--who": colorOf(who) } as React.CSSProperties) : undefined} title={label}>
      <span className="rv-no">{line.old ?? ""}</span>
      <span className="rv-no">{line.new ?? ""}</span>
      <span className="rv-sign">{line.kind === "add" ? "+" : line.kind === "del" ? "−" : ""}</span>
      <Code line={line} pieces={pieces} tokens={tokens} />
    </div>
  );
}

function SplitRows({ lines, pieces, tokens, data }: { lines: ReviewLine[]; pieces: Map<number, Piece[]>; tokens: Map<number, Token[]> | null; data: ReviewData }) {
  const rows: Array<[number | null, number | null]> = [];
  for (let i = 0; i < lines.length; ) {
    if (lines[i]!.kind === "ctx") {
      rows.push([i, i]);
      i++;
      continue;
    }
    const dels: number[] = [];
    while (i < lines.length && lines[i]!.kind === "del") dels.push(i++);
    const adds: number[] = [];
    while (i < lines.length && lines[i]!.kind === "add") adds.push(i++);
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) rows.push([dels[k] ?? null, adds[k] ?? null]);
  }
  const side = (idx: number | null, which: "old" | "new") => {
    if (idx === null) return <div className="rv-line is-empty" />;
    const l = lines[idx]!;
    const who = l.commit ? data.review.commits[l.commit]?.author : undefined;
    return (
      <div className={`rv-line is-${l.kind}`} style={who ? ({ "--who": colorOf(who) } as React.CSSProperties) : undefined}>
        <span className="rv-no">{which === "old" ? (l.old ?? "") : (l.new ?? "")}</span>
        <span className="rv-sign">{l.kind === "add" ? "+" : l.kind === "del" ? "−" : ""}</span>
        <Code line={l} pieces={pieces.get(idx)} tokens={tokens?.get(idx)} />
      </div>
    );
  };
  return (
    <div className="rv-split">
      {rows.map(([a, b], i) => (
        <div key={i} className="rv-split-row">
          {side(a, "old")}
          {side(b, "new")}
        </div>
      ))}
    </div>
  );
}

function Hunk({ file, hunk, index, data }: { file: ReviewFile; hunk: ReviewHunk; index: number; data: ReviewData }) {
  const mode = useReview((s) => s.mode);
  const reviewed = useReview((s) => s.reviewed.has(`${file.path}#${index}`));
  const comments = useReview((s) => s.comments);
  const pieces = usePieces(hunk.lines);
  const tokens = useTokens(file.path, hunk.lines);
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState("");
  const [asLesson, setAsLesson] = useState(false);
  const authors = hunk.commits.map((sha) => data.review.commits[sha]?.author).filter((a): a is ReviewAuthor => !!a);
  const unique = [...new Map(authors.map((a) => [keyOf(a), a])).values()];
  const agent = agentOfHunk(data, hunk);
  const mine = comments.map((c, i) => ({ c, i })).filter(({ c }) => c.path === file.path && c.hunk === index);
  const isPr = data.source.kind === "pr";
  const prComments = useReview((s) => s.prComments);
  const agentReview = useReview((s) => s.agentReview);
  const agentName = useReview((s) => s.agentName);
  const accepted = useReview((s) => s.accepted);
  const minePr = prComments.map((c, i) => ({ c, i })).filter(({ c }) => c.path === file.path && c.hunk === index);
  const fromAgent = (agentReview?.comments ?? []).map((c, i) => ({ c, i })).filter(({ c }) => c.path === file.path && placeComment(data.review, c.path, c.line)?.hunk === index);

  const reject = () => {
    if (!window.confirm(t("Desfazer este trecho em {path}?\n\nVira um commit seu na branch da run; dá para refazer pedindo ao agente.", { path: file.path }))) return;
    void useReview.getState().reject(file.path, index);
  };
  const add = () => {
    if (isPr) {
      const at = hunkAnchor(hunk);
      if (!text.trim() || !at) return;
      useReview.getState().addPrComment({ path: file.path, hunk: index, line: at.line, side: at.side, body: text.trim() });
      setText("");
      setWriting(false);
      return;
    }
    if (!text.trim() || !agent) return;
    useReview.getState().addComment({ path: file.path, hunk: index, text: text.trim(), step: agent.step, agent: agent.name, excerpt: excerptOf(hunk) });
    if (asLesson) {
      void rememberLesson({
        key: reviewLessonKey(data.graphId, agent.step, agent.name),
        agent: agent.name,
        text: text.trim(),
        source: "review",
        ...(data.source.kind === "run" ? { runId: data.source.runId } : {}),
      });
    }
    setText("");
    setAsLesson(false);
    setWriting(false);
  };

  return (
    <section className={`rv-hunk${reviewed ? " is-reviewed" : ""}`}>
      <header className="rv-hunk-head">
        <div className="rv-authors">
          {unique.length ? unique.map((a) => <AuthorChip key={keyOf(a)} author={a} />) : <span className="muted">{t("autor desconhecido")}</span>}
        </div>
        <code className="rv-range">{hunk.header.replace(/^(@@[^@]*@@).*$/, "$1")}</code>
        <span className="spacer" />
        <button className={`rv-act${reviewed ? " on" : ""}`} onClick={() => useReview.getState().toggleReviewed(file.path, index)} title={t("Marca este trecho como revisado")}>
          <Check size={13} aria-hidden /> {reviewed ? t("Revisado") : t("Marcar revisado")}
        </button>
        {((data.editable && agent) || isPr) && (
          <button className="rv-act" onClick={() => setWriting((w) => !w)}>
            <MessageSquare size={13} aria-hidden /> {t("Comentar")}
          </button>
        )}
        {data.editable && (
          <button className="rv-act danger" onClick={reject} title={t("Desfaz só este trecho na branch da run")}>
            <Undo2 size={13} aria-hidden /> {t("Rejeitar")}
          </button>
        )}
      </header>
      {mode === "split" ? (
        <SplitRows lines={hunk.lines} pieces={pieces} tokens={tokens} data={data} />
      ) : (
        <div className="rv-lines">
          {hunk.lines.map((l, i) => (
            <LineRow key={i} line={l} pieces={pieces.get(i)} tokens={tokens?.get(i)} data={data} />
          ))}
        </div>
      )}
      {mine.map(({ c, i }) => (
        <div key={i} className="rv-comment">
          <strong>{t("Você")}</strong> {c.text} <span className="muted">→ {c.agent}</span>
          <button className="icon-btn" onClick={() => useReview.getState().removeComment(i)} aria-label={t("Tirar comentário")}>
            <X size={12} />
          </button>
        </div>
      ))}
      {fromAgent.map(({ c, i }) => (
        <div key={`a${i}`} className={`rv-comment rv-agent-comment sev-${c.severity}`}>
          <label className="check" title={t("Vai junto na revisão enviada ao GitHub")}>
            <input type="checkbox" checked={accepted.has(i)} onChange={() => useReview.getState().toggleAccepted(i)} />
            <span>
              <strong>
                {agentName} · {c.severity === "alta" ? t("importante") : c.severity === "media" ? t("atenção") : t("detalhe")} · {t("linha {n}", { n: c.line })}
              </strong>
              <span>{c.text}</span>
            </span>
          </label>
        </div>
      ))}
      {minePr.map(({ c, i }) => (
        <div key={`p${i}`} className="rv-comment">
          <strong>{t("Você")}</strong> {c.body} <span className="muted">→ {t("GitHub, linha {n}", { n: c.line })}</span>
          <button className="icon-btn" onClick={() => useReview.getState().removePrComment(i)} aria-label={t("Tirar comentário")}>
            <X size={12} />
          </button>
        </div>
      ))}
      {writing && isPr && (
        <div className="rv-write">
          <textarea rows={2} autoFocus value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && add()} placeholder={t("O seu comentário para o autor (vai para o GitHub)")} />
          <button className="primary" disabled={!text.trim()} onClick={add}>
            {t("Adicionar")}
          </button>
        </div>
      )}
      {writing && agent && !isPr && (
        <div className="rv-write">
          <textarea
            rows={2}
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) add();
            }}
            placeholder={t("O que {agent} deve mudar aqui?", { agent: agent.name })}
          />
          <div className="rv-write-side">
            <label className="check" title={t("Ele recebe isto como regra em todas as próximas vezes")}>
              <input type="checkbox" checked={asLesson} onChange={(e) => setAsLesson(e.target.checked)} />
              <span>{t("Virar lição de {agent}", { agent: agent.name })}</span>
            </label>
            <button className="primary" disabled={!text.trim()} onClick={add}>
              {t("Adicionar")}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function FileDiff({ file, data }: { file: ReviewFile; data: ReviewData }) {
  return (
    <div className="rv-file">
      <header className="rv-file-head">
        <code>{file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}</code>
        <span className={`rv-status is-${file.status}`}>{STATUS_LABEL()[file.status]}</span>
        <span className="rv-stat">
          <span className="add">+{file.additions}</span> <span className="del">−{file.deletions}</span>
        </span>
      </header>
      {file.binary ? (
        <p className="muted rv-note">{t("Arquivo binário: sem diff em texto.")}</p>
      ) : file.hunks.length === 0 ? (
        <p className="muted rv-note">{file.status === "renamed" ? t("Só mudou de nome.") : t("Sem mudanças no conteúdo.")}</p>
      ) : (
        file.hunks.map((h, i) => <Hunk key={`${data.review.head}-${i}`} file={file} hunk={h} index={i} data={data} />)
      )}
    </div>
  );
}

const STATUS_LABEL = (): Record<ReviewFile["status"], string> => ({ added: t("novo"), deleted: t("apagado"), modified: t("alterado"), renamed: t("renomeado") });

function SourcePicker() {
  const runs = useReview((s) => s.runs).filter((r) => inCurrentProject(r.repo));
  const [picked, setPicked] = useState<"runs" | "branches" | "prs" | null>(null);
  const [prs, setPrs] = useState<PullRequest[] | null>(null);
  const [prErr, setPrErr] = useState<string | null>(null);
  // Até você escolher, abre no trabalho dos agentes quando houver algum esperando revisão
  const tab = picked ?? (runs.length ? "runs" : "branches");
  const setTab = setPicked;
  const [runId, setRunId] = useState("");
  const [repo, setRepo] = useState(() => currentProject()?.repo ?? loadPref("malha.review.repo"));
  const [branches, setBranches] = useState<{ current: string; branches: string[] } | null>(null);
  const [target, setTarget] = useState("");
  const [source, setSource] = useState("");
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!runId && runs[0]) setRunId(runs[0].runId);
  }, [runs, runId]);
  useEffect(() => {
    if (!repo.trim()) return setBranches(null);
    let alive = true;
    bridge.review
      .branches(repo)
      .then((b) => {
        if (!alive) return;
        setErr(null);
        setBranches(b);
        setTarget(b.current);
        // As branches do próprio Malha (malha/…) ficam por último na escolha automática
        setSource(b.branches.find((x) => x !== b.current && !x.startsWith("malha/")) ?? b.branches.find((x) => x !== b.current) ?? "");
      })
      .catch((e: unknown) => alive && (setBranches(null), setErr(errorText(e))));
    return () => {
      alive = false;
    };
  }, [repo]);

  return (
    <div className="rv-source">
      <div className="segmented" role="tablist">
        <button role="tab" aria-selected={tab === "runs"} className={tab === "runs" ? "on" : undefined} onClick={() => setTab("runs")}>
          {t("Trabalho dos agentes")}
        </button>
        <button role="tab" aria-selected={tab === "branches"} className={tab === "branches" ? "on" : undefined} onClick={() => setTab("branches")}>
          {t("Comparar branches")}
        </button>
        <button
          role="tab"
          aria-selected={tab === "prs"}
          className={tab === "prs" ? "on" : undefined}
          onClick={() => {
            setTab("prs");
            if (!repo.trim()) return;
            setPrErr(null);
            setPrs(null);
            bridge.review.pullRequests(repo).then(setPrs, (e: unknown) => setPrErr(errorText(e)));
          }}
        >
          {t("Pull requests")}
        </button>
      </div>
      {tab === "prs" && (
        <div className="rv-prs">
          {!repo.trim() && <p className="muted">{t("Escolha a pasta do repositório na aba “Comparar branches” (ou um projeto).")}</p>}
          {prErr && (
            <div className="tk-problem">
              <p>{prErr}</p>
              {/GitHub CLI|assistente do GitHub/.test(prErr) && (
                <button className="primary" onClick={() => useUi.getState().setGithubSetup(true)}>
                  {t("Configurar o GitHub")}
                </button>
              )}
            </div>
          )}
          {repo.trim() && !prs && !prErr && <p className="muted">{t("Buscando os pull requests…")}</p>}
          {prs && prs.length === 0 && <p className="muted">{t("Nenhum pull request aberto neste repositório.")}</p>}
          {prs && prs.length > 0 && (
            <ul className="tl-list">
              {prs.map((p) => (
                <li key={p.number} className="tk-row rv-pr-row">
                  <GitPullRequest size={15} aria-hidden />
                  <div className="tk-body">
                    <p className="tk-title">
                      <span className="tk-num">#{p.number}</span> {p.title} {p.draft && <span className="chip">{t("rascunho")}</span>}
                    </p>
                    <p className="tl-meta muted">
                      @{p.author} · <code>{p.head}</code> → <code>{p.base}</code> · <span className="add">+{p.additions}</span> <span className="del">−{p.deletions}</span>
                    </p>
                  </div>
                  <button className="primary" onClick={() => void useReview.getState().open({ kind: "pr", repo, number: p.number })}>
                    {t("Revisar")}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {tab === "prs" ? null : tab === "runs" ? (
        runs.length === 0 ? (
          <p className="muted">{t("Nenhuma execução isolada esperando revisão. Rode um pipeline com “Isolar em um worktree git” marcado.")}</p>
        ) : (
          <div className="row">
            <select value={runId} onChange={(e) => setRunId(e.target.value)}>
              {runs.map((r) => (
                <option key={r.runId} value={r.runId}>
                  {new Date(r.startedAt).toLocaleString(intlLocale(), { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })} · {r.task.replace(/\s+/g, " ").slice(0, 60)} · {r.branch}
                </option>
              ))}
            </select>
            <button className="primary" disabled={!runId} onClick={() => void useReview.getState().open({ kind: "run", runId })}>
              {t("Revisar")}
            </button>
          </div>
        )
      ) : (
        <>
          <div className="row">
            <input value={repo} onChange={(e) => setRepo(e.target.value)} onBlur={() => savePref("malha.review.repo", repo)} placeholder={t("Pasta do repositório")} spellCheck={false} />
            <button
              onClick={async () => {
                const dir = await bridge.pickDirectory();
                if (dir) {
                  setRepo(dir);
                  savePref("malha.review.repo", dir);
                }
              }}
            >
              <FolderOpen size={14} aria-hidden /> {t("Escolher…")}
            </button>
          </div>
          {err && <p className="field-error">{err}</p>}
          {branches && (
            <div className="row rv-branches">
              <GitBranch size={14} aria-hidden />
              <select value={source} onChange={(e) => setSource(e.target.value)} aria-label={t("Branch a revisar")}>
                {branches.branches.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
              <span className="muted">{t("comparada com")}</span>
              <select value={target} onChange={(e) => setTarget(e.target.value)} aria-label={t("Branch de destino")}>
                {branches.branches.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
              <button className="primary" disabled={!source || source === target} onClick={() => void useReview.getState().open({ kind: "branches", repo, target, source })}>
                {t("Comparar")}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function PullRequestForm({ data, onClose }: { data: ReviewData; onClose(): void }) {
  const runs = useReview((s) => s.runs);
  const task = data.source.kind === "run" ? runs.find((r) => r.runId === (data.source as { runId: string }).runId)?.task : undefined;
  const [title, setTitle] = useState(() => (task ? task.replace(/\s+/g, " ").slice(0, 120) : t("{source} em {target}", { source: data.branch, target: data.against })));
  const [body, setBody] = useState(() => prBody(data));
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const send = async () => {
    setBusy(true);
    setErr(null);
    try {
      setUrl((await bridge.github.pullRequest({ source: data.source, title, body })).url);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rv-pr">
      <label className="field">
        <span className="field-label">{t("Título do pull request")}</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className="field">
        <span className="field-label">{t("Descrição (Markdown)")}</span>
        <textarea rows={10} value={body} onChange={(e) => setBody(e.target.value)} spellCheck={false} />
      </label>
      <p className="field-hint">{t("Envia a branch para o remoto origin e abre o pull request com o GitHub CLI (o login que você já fez nele).")}</p>
      {err && <p className="field-error">{err}</p>}
      {url ? (
        <p>
          {t("Pull request aberto:")} <code>{url}</code>{" "}
          <button onClick={() => void navigator.clipboard.writeText(url)}>{t("Copiar link")}</button>
        </p>
      ) : (
        <div className="row">
          <button className="primary" disabled={busy || !title.trim()} onClick={() => void send()}>
            {busy ? t("Enviando…") : t("Abrir pull request")}
          </button>
          <button onClick={onClose}>{t("Cancelar")}</button>
        </div>
      )}
    </div>
  );
}

/** PR de alguém: a revisão do agente e o envio da sua revisão ao GitHub. */
function PrReviewPanel({ data }: { data: ReviewData }) {
  const pr = data.pr!;
  const agents = useAgents((s) => s.agents);
  const agentReview = useReview((s) => s.agentReview);
  const agentRunId = useReview((s) => s.agentRunId);
  const accepted = useReview((s) => s.accepted);
  const prComments = useReview((s) => s.prComments);
  const submitting = useReview((s) => s.submitting);
  const [agentId, setAgentId] = useState(() => loadPref("malha.review.agent"));
  const [body, setBody] = useState("");
  const [event, setEvent] = useState<ReviewEvent>("COMMENT");
  const chosen = agents.find((a) => a.id === agentId);
  useEffect(() => void useAgents.getState().load(), []);
  // Quando a revisão do agente chega, o resumo dele vira o começo do texto (dá para editar)
  useEffect(() => {
    if (agentReview) {
      setBody((b) => b || agentReview.summary);
      setEvent(agentReview.verdict === "mudancas" ? "REQUEST_CHANGES" : agentReview.verdict === "aprovar" ? "APPROVE" : "COMMENT");
    }
  }, [agentReview]);
  const outside = (agentReview?.comments ?? []).filter((c, i) => accepted.has(i) && !placeComment(data.review, c.path, c.line)).length;
  const lineCount = prComments.length + (agentReview?.comments ?? []).filter((c, i) => accepted.has(i) && placeComment(data.review, c.path, c.line)).length;

  return (
    <section className="rv-prpanel" aria-label={t("Revisão do pull request")}>
      <header className="rv-prpanel-head">
        <GitPullRequest size={16} aria-hidden />
        <strong>
          #{pr.number} {pr.title}
        </strong>
        <span className="muted">{t("de @{author}", { author: pr.author })}</span>
      </header>
      {pr.body.trim() && <p className="rv-prpanel-body">{pr.body.trim().slice(0, 600)}</p>}

      <div className="rv-prpanel-agent">
        <span className="field-label">{t("Primeira revisão por um agente")}</span>
        <div className="row">
          <select
            value={chosen?.id ?? ""}
            onChange={(e) => {
              savePref("malha.review.agent", e.target.value);
              setAgentId(e.target.value);
            }}
            aria-label={t("Quem revisa")}
          >
            <option value="">{t("Revisor do Malha (padrão)")}</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <button disabled={!!agentRunId} onClick={() => void useReview.getState().requestAgentReview({ ...(chosen ? { id: chosen.id } : {}), name: chosen?.name ?? t("Revisor do Malha") })}>
            <Bot size={14} aria-hidden /> {agentRunId ? t("Revisando…") : agentReview ? t("Revisar de novo") : t("Pedir uma revisão")}
          </button>
          <span className="field-hint">{t("Ele só lê, numa cópia na versão do PR. Os comentários dele aparecem nas linhas; você escolhe quais vão.")}</span>
        </div>
        {agentReview && (
          <p className="rv-prpanel-verdict">
            <span className={`chip ${agentReview.verdict === "mudancas" ? "chip-failed" : agentReview.verdict === "aprovar" ? "chip-completed" : ""}`}>
              {agentReview.verdict === "mudancas" ? t("sugere pedir mudanças") : agentReview.verdict === "aprovar" ? t("sugere aprovar") : t("só comentários")}
            </span>{" "}
            {agentReview.comments.length === 1 ? t("1 comentário") : t("{n} comentários", { n: agentReview.comments.length })}
          </p>
        )}
      </div>

      <div className="rv-prpanel-send">
        <span className="field-label">{t("A sua revisão")}</span>
        <textarea rows={3} value={body} onChange={(e) => setBody(e.target.value)} placeholder={t("O que você achou, em geral (vai como o texto da revisão)")} />
        <div className="row">
          <div className="seg" role="radiogroup" aria-label={t("Decisão")}>
            {(
              [
                ["COMMENT", t("Só comentar")],
                ["APPROVE", t("Aprovar")],
                ["REQUEST_CHANGES", t("Pedir mudanças")],
              ] as const
            ).map(([v, label]) => (
              <button key={v} role="radio" aria-checked={event === v} className={event === v ? "on" : ""} onClick={() => setEvent(v)}>
                {label}
              </button>
            ))}
          </div>
          <span className="muted">
            {lineCount === 1 ? t("1 comentário nas linhas") : t("{n} comentários nas linhas", { n: lineCount })}
            {outside > 0 && ` · ${outside === 1 ? t("1 fora do diff vai no texto") : t("{n} fora do diff vão no texto", { n: outside })}`}
          </span>
          <span className="spacer" />
          <button
            className="primary"
            disabled={submitting}
            onClick={async () => {
              if (await useReview.getState().submit(event, body)) setBody("");
            }}
          >
            <Send size={14} aria-hidden /> {submitting ? t("Enviando…") : t("Enviar ao GitHub")}
          </button>
        </div>
      </div>
    </section>
  );
}

export function ReviewView() {
  const data = useReview((s) => s.data);
  const loading = useReview((s) => s.loading);
  const error = useReview((s) => s.error);
  const fileName = useReview((s) => s.file);
  const mode = useReview((s) => s.mode);
  const reviewed = useReview((s) => s.reviewed);
  const comments = useReview((s) => s.comments);
  const fixRunId = useReview((s) => s.fixRunId);
  const merging = useMerge((s) => s.state !== null);
  const mergeBusy = useMerge((s) => s.busy);
  const [pr, setPr] = useState(false);
  const [integrating, setIntegrating] = useState(false);
  const [gh, setGh] = useState<GitHubState | null>(null);
  const wizard = useUi((s) => s.githubSetupOpen);

  useEffect(() => {
    void useReview.getState().loadRuns();
  }, []);
  // Confere o GitHub ao abrir e de novo quando o assistente fecha
  useEffect(() => {
    if (!wizard) void bridge.githubSetup.state().then(setGh).catch(() => setGh(null));
  }, [wizard]);
  const ghReady = !!gh?.installed && gh.loggedIn;

  const files = data?.review.files ?? [];
  const file = files.find((f) => f.path === fileName) ?? files[0];
  const totals = files.reduce((a, f) => ({ add: a.add + f.additions, del: a.del + f.deletions }), { add: 0, del: 0 });
  const people = useMemo(() => {
    const all = Object.values(data?.review.commits ?? {}).map((c) => c.author);
    return [...new Map(all.map((a) => [keyOf(a), a])).values()];
  }, [data]);
  const byStep = useMemo(() => {
    const m = new Map<string, { agent: string; n: number }>();
    for (const c of comments) m.set(c.step, { agent: c.agent, n: (m.get(c.step)?.n ?? 0) + 1 });
    return [...m];
  }, [comments]);

  const integrate = async () => {
    if (data?.source.kind !== "run") return;
    if (!window.confirm(t("Integrar a branch {branch} na sua branch atual?", { branch: data.branch }))) return;
    setIntegrating(true);
    try {
      const res = await bridge.workspace.integrate(data.source.runId);
      useUi.getState().notify({ kind: res.ok ? "info" : "error", text: res.message });
      if (res.ok) {
        useReview.setState({ data: null });
        void useReview.getState().loadRuns();
      } else if (res.conflicts?.length && window.confirm(t("Deu conflito com a sua branch. Abrir o merge para resolver (bloco a bloco ou com um agente)?"))) {
        await useMerge.getState().start({ runId: data.source.runId });
      }
    } catch (err) {
      useUi.getState().notify({ kind: "error", text: errorText(err) });
    } finally {
      setIntegrating(false);
    }
  };
  const startMerge = () => {
    if (data?.source.kind !== "branches") return;
    const { repo, target, source } = data.source;
    if (!window.confirm(t("Fazer o merge de {source} em {target}? Você vê e resolve os conflitos antes de qualquer mudança na sua branch.", { source, target }))) return;
    void useMerge.getState().start({ repo, target, source });
  };

  return (
    <main className="page review">
      <div className="page-inner rv-inner">
      <header className="page-head">
        <div>
          <h1>{t("Revisão")}</h1>
          <p className="muted">{t("O que os agentes e as pessoas do time mudaram: verde entrou, vermelho saiu, e cada trecho diz quem fez.")}</p>
        </div>
        {data && (
          <button onClick={() => void useReview.getState().reload()} disabled={loading}>
            <RefreshCw size={14} aria-hidden /> {t("Atualizar")}
          </button>
        )}
      </header>

      <MergeUndoBar />
      {merging ? <MergePanel /> : <SourcePicker />}
      {error && <p className="field-error">{error}</p>}
      {loading && <p className="muted">{t("Lendo o histórico do git…")}</p>}

      {data && !merging && (
        <>
          <div className="rv-summary">
            <span>
              <GitBranch size={14} aria-hidden /> <code>{data.branch}</code> <span className="muted">{t("contra")}</span> <code>{data.against}</code>
            </span>
            <span>{files.length === 1 ? t("1 arquivo") : t("{n} arquivos", { n: files.length })}</span>
            <span className="rv-stat">
              <span className="add">+{totals.add}</span> <span className="del">−{totals.del}</span>
            </span>
            <span className="rv-authors">
              {people.map((a) => (
                <AuthorChip key={keyOf(a)} author={a} compact />
              ))}
            </span>
            <span className="spacer" />
            <div className="segmented rv-mode" role="radiogroup" aria-label={t("Como mostrar o diff")}>
              <button role="radio" aria-checked={mode === "unified"} className={mode === "unified" ? "on" : undefined} onClick={() => useReview.getState().setMode("unified")}>
                <Rows2 size={13} aria-hidden /> {t("Unificado")}
              </button>
              <button role="radio" aria-checked={mode === "split"} className={mode === "split" ? "on" : undefined} onClick={() => useReview.getState().setMode("split")}>
                <Columns2 size={13} aria-hidden /> {t("Lado a lado")}
              </button>
            </div>
            {data.pr ? (
              <a className="tl-link" href={data.pr.url} target="_blank" rel="noreferrer">
                {t("Abrir no GitHub")}
              </a>
            ) : (
            <>
            <button
              onClick={() => (ghReady ? setPr((p) => !p) : useUi.getState().setGithubSetup(true))}
              title={ghReady ? t("Envia a branch para o GitHub e abre um pull request") : t("Primeiro conecte o GitHub: o assistente ensina a instalar e entrar")}
            >
              {ghReady ? t("Pull request") : t("Pull request (conectar o GitHub)")}
            </button>
            {data.editable ? (
              <button className="primary" disabled={integrating || mergeBusy} onClick={() => void integrate()} title={t("Mescla a branch da run na branch atual do repositório")}>
                <GitMerge size={14} aria-hidden /> {t("Integrar")}
              </button>
            ) : (
              <button className="primary" disabled={mergeBusy} onClick={startMerge} title={t("Junta esta branch na de destino, resolvendo os conflitos antes")}>
                <GitMerge size={14} aria-hidden /> {t("Fazer merge")}
              </button>
            )}
            </>
            )}
          </div>
          {data.pr && <PrReviewPanel data={data} />}
          {pr && <PullRequestForm data={data} onClose={() => setPr(false)} />}

          {files.length === 0 ? (
            <p className="muted">{t("Nenhuma mudança para revisar.")}</p>
          ) : (
            <div className="rv-body">
              <nav className="rv-files" aria-label={t("Arquivos alterados")}>
                {files.map((f) => {
                  const done = f.hunks.length > 0 && f.hunks.every((_, i) => reviewed.has(`${f.path}#${i}`));
                  const who = f.commits.map((sha) => data.review.commits[sha]?.author).filter((a): a is ReviewAuthor => !!a);
                  return (
                    <button key={f.path} className={`rv-file-item${f.path === file?.path ? " on" : ""}`} onClick={() => useReview.getState().selectFile(f.path)} title={f.path}>
                      <span className={`rv-dot-status is-${f.status}`} aria-hidden />
                      <span className="rv-file-name">{f.path}</span>
                      {done && <Check size={12} aria-label={t("Revisado")} />}
                      <span className="rv-who" aria-hidden>
                        {[...new Map(who.map((a) => [keyOf(a), a])).values()].slice(0, 3).map((a) => (
                          <i key={keyOf(a)} style={{ background: colorOf(a) }} />
                        ))}
                      </span>
                      <span className="rv-stat">
                        <span className="add">+{f.additions}</span> <span className="del">−{f.deletions}</span>
                      </span>
                    </button>
                  );
                })}
              </nav>
              <div className="rv-diff">{file && <FileDiff file={file} data={data} />}</div>
            </div>
          )}

          {byStep.length > 0 && (
            <div className="rv-fixbar">
              {byStep.map(([step, { agent, n }]) => (
                <div key={step} className="rv-fix">
                  <span>{n === 1 ? t("1 comentário para {agent}", { agent }) : t("{n} comentários para {agent}", { n, agent })}</span>
                  <button className="primary" disabled={!!fixRunId} onClick={() => void useReview.getState().requestFix(step)}>
                    {t("Pedir ajuste")}
                  </button>
                </div>
              ))}
            </div>
          )}
          {fixRunId && <p className="muted">{t("Ajuste em andamento: a revisão atualiza sozinha quando terminar.")}</p>}
        </>
      )}
      </div>
    </main>
  );
}
