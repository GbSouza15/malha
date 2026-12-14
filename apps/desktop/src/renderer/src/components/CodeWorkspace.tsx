import { Check, ChevronDown, ChevronRight, Code2, FileCode, Folder, Maximize2, Minimize2, Pencil, Save, Square, Undo2, X } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { create } from "zustand";
import type { SessionFile } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { highlightLines, langOf, type Token } from "../lib/highlight";
import { t } from "../lib/i18n";
import { diffLines, hunksOf, oldLinesOf, replaceRange, splitText, type DiffOp, type Hunk } from "../lib/lineDiff";
import { loadPref, savePref } from "../lib/prefs";
import { relativeTo } from "../lib/codePaths";
import { eventList } from "../lib/runview";
import { useChat } from "../state/chat";
import { useLayout } from "../state/layout";
import { useRun } from "../state/run";
import { useUi } from "../state/ui";
import { Code } from "./ChangesView";

// O modo Código: os arquivos da sessão à esquerda, o arquivo aberto no meio (o diff de tudo o que a sessão mudou nele,
// editável) e a conversa ao lado. Enquanto o time trabalha, a lista e o diff acompanham cada edição.

type Filter = "changed" | "all" | "requests";

interface CodeView {
  /** Por sessão: os arquivos abertos em abas e o da frente. */
  tabs: Record<string, { open: string[]; active: string | null }>;
  filter: Filter;
  /** Abrir sozinho o arquivo que o agente está editando. */
  follow: boolean;
  /** Trechos marcados como "Manter" (vistos), por sessão e arquivo. */
  kept: Record<string, true>;
  /** Arquivos que você salvou nesta sessão (vão junto no próximo pedido). */
  mine: Record<string, string[]>;
  openFile(conv: string, path: string): void;
  closeFile(conv: string, path: string): void;
  setFilter(f: Filter): void;
  setFollow(on: boolean): void;
  keep(key: string): void;
  saved(conv: string, path: string): void;
  sent(conv: string): void;
}

export const useCodeView = create<CodeView>((set) => ({
  tabs: {},
  filter: "changed",
  follow: loadPref("malha.code.follow", "1") === "1",
  kept: {},
  mine: {},
  openFile: (conv, path) =>
    set((s) => {
      const cur = s.tabs[conv] ?? { open: [], active: null };
      const open = cur.open.includes(path) ? cur.open : [...cur.open, path].slice(-12);
      return { tabs: { ...s.tabs, [conv]: { open, active: path } } };
    }),
  closeFile: (conv, path) =>
    set((s) => {
      const cur = s.tabs[conv];
      if (!cur) return s;
      const i = cur.open.indexOf(path);
      const open = cur.open.filter((p) => p !== path);
      const active = cur.active === path ? (open[Math.min(i, open.length - 1)] ?? null) : cur.active;
      return { tabs: { ...s.tabs, [conv]: { open, active } } };
    }),
  setFilter: (filter) => set({ filter }),
  setFollow: (follow) => {
    savePref("malha.code.follow", follow ? "1" : "0");
    set({ follow });
  },
  keep: (key) => set((s) => ({ kept: { ...s.kept, [key]: true } })),
  saved: (conv, path) => set((s) => ({ mine: { ...s.mine, [conv]: [...new Set([...(s.mine[conv] ?? []), path])] } })),
  sent: (conv) =>
    set((s) => {
      const { [conv]: _gone, ...rest } = s.mine;
      return { mine: rest };
    }),
}));

const EDIT_TOOLS = /^(Edit|Write|MultiEdit|NotebookEdit) (.+)$/;

/** O arquivo que o agente está editando agora (pelo último passo dele), relativo à pasta da sessão. */
export function useLiveFile(workCwd: string | undefined): string | null {
  const log = useRun((s) => s.events);
  const busy = useChat((s) => s.busy);
  return useMemo(() => {
    if (!busy || !workCwd) return null;
    const list = eventList(log);
    for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i]!;
      if (e.type !== "node.progress" || e.kind !== "tool") continue;
      const m = EDIT_TOOLS.exec(e.text);
      if (!m) return null; // o passo mais novo não é uma edição: não está editando agora
      return relativeTo(workCwd, m[2]!.trim());
    }
    return null;
  }, [log, busy, workCwd]);
}

interface ChangedFile {
  path: string;
  additions: number;
  deletions: number;
  binary: boolean;
}

/** O que a sessão mudou até agora; atualiza enquanto o time trabalha (no máximo uma vez a cada 800 ms). */
function useChanged(conv: string | undefined): { files: ChangedFile[]; tick: number; refresh(): void } {
  const [files, setFiles] = useState<ChangedFile[]>([]);
  const [tick, setTick] = useState(0);
  const steps = useRun((s) => s.events.size);
  const busy = useChat((s) => s.busy);
  const want = useRef(0);
  const refresh = useCallback(() => {
    want.current++;
    setTick((x) => x + 1);
  }, []);
  // Um passo novo do time (ou o fim do pedido): olha de novo, sem passar de uma vez a cada 800 ms.
  useEffect(() => {
    const timer = setTimeout(refresh, busy ? 800 : 0);
    return () => clearTimeout(timer);
  }, [steps, busy, refresh]);
  useEffect(() => {
    if (!conv) return setFiles([]);
    let alive = true;
    bridge.chat
      .sessionChanges(conv)
      .then((r) => alive && setFiles((r?.changes?.files ?? []).map((f) => ({ path: f.path, additions: f.additions, deletions: f.deletions, binary: f.binary }))))
      .catch(() => alive && setFiles([]));
    return () => {
      alive = false;
    };
  }, [conv, tick]);
  return { files, tick, refresh };
}

export function CodeWorkspace({ requests }: { requests: React.ReactNode }) {
  const current = useChat((s) => s.current);
  const busy = useChat((s) => s.busy);
  const conv = current?.id;
  const { files, tick, refresh } = useChanged(conv);
  const filter = useCodeView((s) => s.filter);
  const follow = useCodeView((s) => s.follow);
  const tabs = useCodeView((s) => (conv ? s.tabs[conv] : undefined));
  const live = useLiveFile(current?.workCwd);
  const active = tabs?.active ?? null;

  // Seguir o agente: o arquivo que ele começa a editar abre na frente.
  useEffect(() => {
    if (conv && follow && live) useCodeView.getState().openFile(conv, live);
  }, [conv, follow, live]);

  if (!current) {
    return (
      <section className="sess-page" aria-label={t("Código")}>
        <p className="team-hint">{t("Mande o primeiro pedido: o que o time mudar aparece aqui, arquivo por arquivo, e dá para editar.")}</p>
      </section>
    );
  }
  const stat = files.find((f) => f.path === active);
  return (
    <section className="cw" aria-label={t("Código")}>
      <aside className="cw-side" aria-label={t("Arquivos")}>
        <div className="segmented cw-seg" role="radiogroup" aria-label={t("Quais arquivos")}>
          {(
            [
              ["changed", files.length ? t("Mudados · {n}", { n: files.length }) : t("Mudados")],
              ["all", t("Todos")],
              ["requests", t("Revisar")],
            ] as Array<[Filter, string]>
          ).map(([id, label]) => (
            <button key={id} role="radio" aria-checked={filter === id} className={filter === id ? "on" : undefined} onClick={() => useCodeView.getState().setFilter(id)}>
              {label}
            </button>
          ))}
        </div>
        {filter === "changed" ? (
          <ChangedList conv={current.id} files={files} active={active} live={live} />
        ) : filter === "all" ? (
          <AllFiles conv={current.id} changed={files} active={active} live={live} />
        ) : (
          <p className="team-hint cw-hint">{t("Ao lado: commit, push e PR, comentários no diff para o time e cada pedido com o botão de desfazer.")}</p>
        )}
      </aside>
      <div className="cw-main">
        {filter === "requests" ? (
          <div className="cw-requests">{requests}</div>
        ) : (
          <>
            <FileTabs conv={current.id} open={tabs?.open ?? []} active={active} live={live} />
            {active ? (
              <FileView key={`${current.id}:${active}`} conv={current.id} path={active} stat={stat} live={live === active} busy={busy} readOnly={current.state !== "active" || !!current.review} tick={tick} onSaved={refresh} />
            ) : (
              <div className="cw-empty">
                <FileCode size={22} aria-hidden />
                <p className="muted">{files.length ? t("Escolha um arquivo à esquerda para ver o que mudou e editar.") : busy ? t("O time está trabalhando: os arquivos aparecem aqui assim que ele mudar algum.") : t("Nada mudou nesta sessão ainda. Em Todos, dá para abrir qualquer arquivo do projeto.")}</p>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function ChangedList({ conv, files, active, live }: { conv: string; files: ChangedFile[]; active: string | null; live: string | null }) {
  if (!files.length) return <p className="team-hint cw-hint">{t("Nenhum arquivo mudado ainda.")}</p>;
  return (
    <ul className="cw-list">
      {files.map((f) => {
        const name = f.path.slice(f.path.lastIndexOf("/") + 1);
        const dir = f.path.slice(0, f.path.length - name.length - 1);
        return (
          <li key={f.path}>
            <button className={`cw-file${active === f.path ? " on" : ""}`} onClick={() => useCodeView.getState().openFile(conv, f.path)} title={f.path}>
              <span className="cw-file-name">
                {name}
                {dir && <span className="cw-file-dir">{dir}</span>}
              </span>
              {live === f.path ? (
                <span className="cw-now">
                  <span className="live-dot" aria-hidden /> {t("editando agora")}
                </span>
              ) : f.binary ? (
                <span className="muted">{t("binário")}</span>
              ) : (
                <span className="cw-stat">
                  {f.additions > 0 && <span className="add">+{f.additions}</span>} {f.deletions > 0 && <span className="del">−{f.deletions}</span>}
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

interface TreeNode {
  name: string;
  path: string;
  dirs: Map<string, TreeNode>;
  files: string[];
}

function buildTree(paths: readonly string[]): TreeNode {
  const root: TreeNode = { name: "", path: "", dirs: new Map(), files: [] };
  for (const p of paths) {
    const parts = p.split("/");
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const name = parts[i]!;
      let next = node.dirs.get(name);
      if (!next) {
        next = { name, path: node.path ? `${node.path}/${name}` : name, dirs: new Map(), files: [] };
        node.dirs.set(name, next);
      }
      node = next;
    }
    node.files.push(p);
  }
  return root;
}

/** Todos os arquivos da pasta da sessão, em pastas (fechadas até você abrir). O que mudou fica marcado. */
function AllFiles({ conv, changed, active, live }: { conv: string; changed: ChangedFile[]; active: string | null; live: string | null }) {
  const [paths, setPaths] = useState<string[] | null>(null);
  const [openDirs, setOpenDirs] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let alive = true;
    bridge.code
      .files(conv)
      .then((p) => alive && setPaths([...p].sort((a, b) => a.localeCompare(b))))
      .catch(() => alive && setPaths([]));
    return () => {
      alive = false;
    };
  }, [conv]);
  const tree = useMemo(() => buildTree(paths ?? []), [paths]);
  const marks = useMemo(() => new Set(changed.map((f) => f.path)), [changed]);
  if (!paths) return <p className="team-hint cw-hint">{t("Lendo os arquivos…")}</p>;
  const toggle = (p: string) =>
    setOpenDirs((s) => {
      const n = new Set(s);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      return n;
    });
  const render = (node: TreeNode, depth: number): React.ReactNode[] => [
    ...[...node.dirs.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .flatMap((d) => {
        const open = openDirs.has(d.path);
        const hasChange = changed.some((f) => f.path.startsWith(`${d.path}/`));
        return [
          <li key={`d:${d.path}`}>
            <button className={`cw-dir${hasChange ? " changed" : ""}`} style={{ paddingLeft: 8 + depth * 12 }} onClick={() => toggle(d.path)} aria-expanded={open}>
              {open ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
              <Folder size={13} aria-hidden /> {d.name}
            </button>
          </li>,
          ...(open ? render(d, depth + 1) : []),
        ];
      }),
    ...node.files.map((p) => (
      <li key={p}>
        <button className={`cw-file tree${active === p ? " on" : ""}${marks.has(p) ? " changed" : ""}`} style={{ paddingLeft: 22 + depth * 12 }} onClick={() => useCodeView.getState().openFile(conv, p)} title={p}>
          <span className="cw-file-name">{p.slice(p.lastIndexOf("/") + 1)}</span>
          {live === p ? <span className="live-dot" aria-label={t("editando agora")} /> : marks.has(p) ? <span className="cw-mark">M</span> : null}
        </button>
      </li>
    )),
  ];
  return <ul className="cw-list cw-tree">{render(tree, 0)}</ul>;
}

function FileTabs({ conv, open, active, live }: { conv: string; open: string[]; active: string | null; live: string | null }) {
  const follow = useCodeView((s) => s.follow);
  return (
    <div className="cw-tabs" role="tablist" aria-label={t("Arquivos abertos")}>
      {open.map((p) => (
        <div key={p} className={`cw-tab${active === p ? " on" : ""}`}>
          <button role="tab" aria-selected={active === p} onClick={() => useCodeView.getState().openFile(conv, p)} title={p}>
            {live === p && <span className="live-dot" aria-hidden />}
            {p.slice(p.lastIndexOf("/") + 1)}
          </button>
          <button className="cw-tab-x" onClick={() => useCodeView.getState().closeFile(conv, p)} aria-label={t("Fechar {name}", { name: p })}>
            <X size={11} />
          </button>
        </div>
      ))}
      <span className="spacer" />
      <BigToggle />
      <label className="cw-follow" title={t("Abre sozinho o arquivo que o agente começa a editar")}>
        <input type="checkbox" role="switch" checked={follow} onChange={(e) => useCodeView.getState().setFollow(e.target.checked)} />
        {t("Seguir o agente")}
      </label>
    </div>
  );
}

/** Código grande: esconde a lista de sessões e põe a conversa estreita à direita (e volta). */
function BigToggle() {
  const big = useLayout((s) => s.preset === "code");
  return (
    <button className="icon-btn cw-big" onClick={() => useLayout.getState().apply(big ? "balanced" : "code")} title={big ? t("Voltar ao tamanho de antes") : t("Código grande: conversa estreita à direita")} aria-label={big ? t("Voltar ao tamanho de antes") : t("Código grande")} aria-pressed={big}>
      {big ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
    </button>
  );
}

const MAX_ROWS = 4000;

/** Um arquivo: o diff de tudo o que a sessão mudou nele, com o lado novo editável (trecho a trecho ou o arquivo todo). */
const FileView = memo(function FileView(props: { conv: string; path: string; stat: ChangedFile | undefined; live: boolean; busy: boolean; readOnly: boolean; tick: number; onSaved(): void }) {
  const { conv, path, live, busy, readOnly, tick, onSaved } = props;
  const notify = useUi((s) => s.notify);
  const [file, setFile] = useState<SessionFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const [editing, setEditing] = useState<{ start: number; count: number } | null>(null);
  const [whole, setWhole] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const loaded = useRef<{ now: string | null; eol: "\r\n" | "\n" }>({ now: null, eol: "\n" });
  const text = lines.join(loaded.current.eol);
  const dirty = file !== null && !file.binary && !file.tooBig && (loaded.current.now === null ? lines.length > 1 || lines[0] !== "" : text !== loaded.current.now);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  // Abre (e reabre quando o time muda a pasta, se você não tem nada por salvar aqui).
  useEffect(() => {
    if (dirtyRef.current) return;
    let alive = true;
    bridge.code
      .file(conv, path)
      .then((f) => {
        if (!alive || dirtyRef.current) return;
        const split = splitText(f.now ?? "");
        loaded.current = { now: f.now, eol: split.eol };
        setFile(f);
        setLines(f.now === null ? [""] : split.lines);
        setError(null);
      })
      .catch((err) => alive && setError(errorText(err)));
    return () => {
      alive = false;
    };
  }, [conv, path, tick, reload]);

  const before = useMemo(() => (file?.before == null ? [] : splitText(file.before).lines), [file]);
  const deleted = file !== null && file.now === null && loaded.current.now === null && !dirty;
  const ops = useMemo(() => (file && !file.binary && !file.tooBig ? diffLines(before, deleted ? [] : lines) : []), [file, before, lines, deleted]);
  const hunks = useMemo(() => hunksOf(ops), [ops]);
  const lang = langOf(path);
  const newTokens = useMemo(() => (lang && lines.length <= MAX_ROWS ? highlightLines(lang, lines) : null), [lang, lines]);
  const oldTokens = useMemo(() => (lang && before.length <= MAX_ROWS ? highlightLines(lang, before) : null), [lang, before]);
  const kept = useCodeView((s) => s.kept);
  const canEdit = !busy && !readOnly && !!file && !file.binary && !file.tooBig;

  const save = async () => {
    if (!canEdit || !dirty || saving) return;
    setSaving(true);
    try {
      await bridge.code.save(conv, path, text, loaded.current.now);
      loaded.current = { ...loaded.current, now: text };
      setFile((f) => (f ? { ...f, now: text } : f));
      setEditing(null);
      setWhole(false);
      useCodeView.getState().saved(conv, path);
      onSaved();
      notify({ kind: "info", text: t("Salvo: {path}. Vai junto no próximo pedido, para o time não desfazer.", { path }) });
    } catch (err) {
      notify({ kind: "error", text: errorText(err) });
    } finally {
      setSaving(false);
    }
  };
  // Descartar abre de novo o arquivo como ele está agora (o time ou outro editor pode ter mudado no meio).
  const discard = () => {
    dirtyRef.current = false;
    setLines(loaded.current.now === null ? [""] : splitText(loaded.current.now).lines);
    setEditing(null);
    setWhole(false);
    setReload((x) => x + 1);
  };
  const onKey = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void save();
    } else if (e.key === "Escape" && (editing || whole)) {
      setEditing(null);
      setWhole(false);
    }
  };
  const undoHunk = (h: Hunk) => setLines((cur) => replaceRange(cur, h.newStart, h.newCount, oldLinesOf(h)));
  const editHunk = (h: Hunk) => canEdit && setEditing({ start: h.newStart, count: h.newCount });

  const row = (o: DiffOp, i: number, h?: Hunk) => (
    <div key={i} className={`diffline ${o.kind === "+" ? "add" : o.kind === "-" ? "del" : "ctx"}${live && h && o.kind === "+" ? " now" : ""}`} onDoubleClick={() => h && o.kind !== "-" && editHunk(h)}>
      <span className="dl-gutter">
        <span className="dl-num">{o.kind === "-" ? (o.oldNo ?? "") : (o.newNo ?? "")}</span>
      </span>
      <span className="dl-sign" aria-hidden>
        {o.kind === " " ? "" : o.kind}
      </span>
      <span className="dl-text">{tokensFor(o, newTokens, oldTokens) ? <Code tokens={tokensFor(o, newTokens, oldTokens)!} /> : o.text || " "}</span>
    </div>
  );

  if (error) return <div className="cw-empty"><p className="field-error">{error}</p></div>;
  if (!file) return <div className="cw-empty"><p className="muted">{t("Abrindo…")}</p></div>;

  return (
    <div className="cw-file-view" onKeyDown={onKey}>
      <div className="cw-bar">
        <span className="cw-path" title={path}>
          {path}
        </span>
        {props.stat && !props.stat.binary && (
          <span className="cw-stat">
            <span className="add">+{props.stat.additions}</span> <span className="del">−{props.stat.deletions}</span>
          </span>
        )}
        <span className="spacer" />
        {dirty && (
          <span className="cw-dirty">
            <span className="cw-dirty-dot" aria-hidden /> {t("mudança sua não salva")}
          </span>
        )}
        {dirty && (
          <>
            <button onClick={discard} disabled={saving}>
              {t("Descartar")}
            </button>
            <button className="primary" onClick={() => void save()} disabled={!canEdit || saving} title="Ctrl+S">
              <Save size={13} aria-hidden /> {saving ? t("Salvando…") : t("Salvar")}
            </button>
          </>
        )}
        {!dirty && canEdit && !whole && (
          <button onClick={() => setWhole(true)} title={t("Editar o arquivo inteiro")}>
            <Pencil size={13} aria-hidden /> {t("Editar")}
          </button>
        )}
        <button className="icon-btn" onClick={() => useUi.getState().setSessionTab("editor")} title={t("Abrir no Editor (VS Code)")} aria-label={t("Abrir no Editor (VS Code)")}>
          <Code2 size={14} />
        </button>
      </div>
      {busy && !readOnly && (
        <div className={`cw-banner${live ? " live" : ""}`}>
          <span className="live-dot" aria-hidden />
          <span>{live ? t("O time está editando este arquivo. As mudanças aparecem aqui conforme ele escreve.") : t("O time está trabalhando: os arquivos ficam só para ver até o pedido terminar.")}</span>
          <span className="spacer" />
          <button onClick={() => void useChat.getState().cancel()}>
            <Square size={11} aria-hidden /> {t("Parar e editar")}
          </button>
        </div>
      )}
      {!busy && !readOnly && hunks.length > 0 && !whole && <div className="cw-note">{t("Dois cliques num trecho para editar ali mesmo · Manter marca como visto · Desfazer volta ao que era · Ctrl+S salva")}</div>}
      <div className="cw-body">
        {file.binary ? (
          <p className="muted cw-pad">{t("Arquivo binário: abra no Editor para ver.")}</p>
        ) : file.tooBig ? (
          <p className="muted cw-pad">{t("Arquivo grande demais para editar aqui: abra no Editor.")}</p>
        ) : whole ? (
          <textarea className="cw-whole" autoFocus spellCheck={false} value={text} onChange={(e) => setLines(e.target.value.split(/\r?\n/))} aria-label={t("Conteúdo de {path}", { path })} />
        ) : !hunks.length ? (
          <div className="diff cw-diff" role="region" aria-label={t("Conteúdo de {path}", { path })}>
            {deleted ? <div className="diffline meta">{t("Arquivo apagado.")}</div> : null}
            {lines.slice(0, MAX_ROWS).map((text, i) => row({ kind: " ", newNo: i + 1, text }, i))}
            {lines.length > MAX_ROWS && <div className="diffline meta">{t("{n} linhas ocultas: abra no Editor", { n: lines.length - MAX_ROWS })}</div>}
          </div>
        ) : (
          <div className="diff cw-diff" role="region" aria-label={t("Diferenças em {path}", { path })}>
            {file.before === null && <div className="diffline meta">{t("Arquivo novo nesta sessão.")}</div>}
            {deleted && <div className="diffline meta">{t("Arquivo apagado nesta sessão. Desfazer traz ele de volta.")}</div>}
            {hunks.map((h, k) => {
              const keepKey = `${conv}|${path}|${h.key}`;
              const isEditing = editing && editing.start === h.newStart;
              if (kept[keepKey] && !isEditing) {
                return (
                  <div key={h.key + k} className="cw-hunk-kept">
                    <Check size={12} aria-hidden /> {t("Trecho mantido · linhas {a}–{b}", { a: h.newStart + 1, b: h.newStart + h.newCount })}
                  </div>
                );
              }
              return (
                <div key={h.key + k} className="cw-hunk">
                  <div className="cw-hunk-head">
                    <span>
                      @@ −{h.oldStart + 1},{h.oldCount} +{h.newStart + 1},{h.newCount} @@
                    </span>
                    <span className="spacer" />
                    {canEdit && !isEditing && (
                      <>
                        <button className="link-btn" onClick={() => editHunk(h)}>
                          <Pencil size={12} aria-hidden /> {t("Editar")}
                        </button>
                        <button className="link-btn" onClick={() => useCodeView.getState().keep(keepKey)}>
                          <Check size={12} aria-hidden /> {t("Manter")}
                        </button>
                        <button className="link-btn" onClick={() => undoHunk(h)}>
                          <Undo2 size={12} aria-hidden /> {t("Desfazer")}
                        </button>
                      </>
                    )}
                    {isEditing && (
                      <button className="link-btn" onClick={() => setEditing(null)}>
                        {t("Pronto")}
                      </button>
                    )}
                  </div>
                  {isEditing ? (
                    <HunkEditor
                      lines={lines.slice(editing.start, editing.start + editing.count)}
                      onChange={(repl) => {
                        setLines((cur) => replaceRange(cur, editing.start, editing.count, repl));
                        setEditing({ start: editing.start, count: repl.length });
                      }}
                    />
                  ) : (
                    h.rows.slice(0, MAX_ROWS).map((o, i) => row(o, i, h))
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
});

function tokensFor(o: DiffOp, newTokens: Token[][] | null, oldTokens: Token[][] | null): Token[] | null {
  if (o.kind === "-") return o.oldNo && oldTokens ? (oldTokens[o.oldNo - 1] ?? null) : null;
  return o.newNo && newTokens ? (newTokens[o.newNo - 1] ?? null) : null;
}

/** As linhas de um trecho para editar ali mesmo (Esc ou Pronto fecha; Ctrl+S salva o arquivo). */
function HunkEditor({ lines, onChange }: { lines: string[]; onChange(lines: string[]): void }) {
  const value = lines.join("\n");
  return (
    <textarea
      className="cw-hunk-edit"
      autoFocus
      spellCheck={false}
      value={value}
      rows={Math.min(30, Math.max(3, lines.length + 1))}
      onChange={(e) => onChange(e.target.value.split(/\r?\n/))}
      aria-label={t("Editar este trecho")}
    />
  );
}
