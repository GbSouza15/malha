import { BadgeCheck, CircleCheck, CircleX, Copy, Download, Search, Trash2, Upload, Zap } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ActionManifest, ActionPublic, ActionRunResult, CatalogEntry } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { BUILTIN_ACTIONS, checkManifest } from "../../../shared/actions";
import { errorText } from "../lib/errors";
import { t } from "../lib/i18n";
import { useActions } from "../state/actions";
import { useUi } from "../state/ui";

// Ações: passos prontos que o time usa para falar com serviços de fora (mandar mensagem, postar). Cada uma declara
// os endereços a que vai e as credenciais que pede; as que mandam algo para fora pedem confirmação a cada uso.

function Credentials({ a }: { a: ActionPublic }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const m = a.manifest;
  if (m.credentials.length === 0) return null;
  const changed = Object.values(values).some((v) => v.trim());
  const save = async () => {
    setBusy(true);
    if (await useActions.getState().setCredentials(m.id, values)) setValues({});
    setBusy(false);
  };
  return (
    <div className="action-creds">
      {m.credentials.map((c) => {
        const saved = !a.missing.includes(c.name);
        return (
          <label key={c.name} className="field">
            <span className="field-label">
              {c.label} {saved ? <span className="action-ok">{t("guardada")}</span> : <span className="field-error">{t("falta")}</span>}
            </span>
            <input
              type="password"
              value={values[c.name] ?? ""}
              onChange={(e) => setValues((v) => ({ ...v, [c.name]: e.target.value }))}
              placeholder={saved ? t("guardada (deixe vazio para manter)") : (c.prefix ?? "")}
              spellCheck={false}
              autoComplete="off"
            />
            {c.help && <span className="field-hint">{c.help}</span>}
          </label>
        );
      })}
      <div className="row">
        <button className="primary" disabled={!changed || busy} onClick={() => void save()}>
          {busy ? t("Guardando…") : t("Guardar credenciais")}
        </button>
        {a.unencrypted && <span className="field-error">{t("sem cofre no sistema: guardado sem cifra")}</span>}
      </div>
    </div>
  );
}

function TestRun({ a }: { a: ActionPublic }) {
  const m = a.manifest;
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: true; result: ActionRunResult } | { ok: false; error: string } | null>(null);
  const run = async () => {
    setBusy(true);
    setResult(null);
    setResult(await useActions.getState().test(m.id, values));
    setBusy(false);
  };
  const ready = a.missing.length === 0 && m.inputs.every((f) => !f.required || (values[f.name] !== undefined && values[f.name] !== ""));
  return (
    <div className="action-test">
      {m.inputs.map((f) => (
        <label key={f.name} className={f.type === "boolean" ? "check" : "field"}>
          {f.type === "boolean" ? (
            <>
              <input type="checkbox" checked={values[f.name] === true} onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.checked }))} />
              <span>{f.label}</span>
            </>
          ) : (
            <>
              <span className="field-label">
                {f.label}
                {!f.required && <span className="muted"> · {t("opcional")}</span>}
              </span>
              {f.type === "text" ? (
                <textarea rows={3} value={String(values[f.name] ?? "")} onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))} maxLength={f.maxLength} />
              ) : (
                <input type={f.type === "number" ? "number" : "text"} value={String(values[f.name] ?? "")} onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))} maxLength={f.maxLength} />
              )}
              {f.description && <span className="field-hint">{f.description}</span>}
            </>
          )}
        </label>
      ))}
      {m.sends && <p className="note">{t("Isto roda de verdade: o conteúdo vai para {hosts}.", { hosts: m.hosts.join(", ") })}</p>}
      <div className="row">
        <button className="primary" disabled={!ready || busy} onClick={() => void run()} title={a.missing.length ? t("Preencha as credenciais primeiro") : undefined}>
          {busy ? t("Rodando…") : t("Rodar agora")}
        </button>
      </div>
      {result &&
        (result.ok && result.result.ok ? (
          <div className="mcp-result is-ok">
            <CircleCheck size={14} aria-hidden /> {t("Deu certo (HTTP {status}, {ms} ms)", { status: result.result.status, ms: result.result.durationMs })}
            {Object.keys(result.result.outputs).length > 0 && <code className="action-body">{JSON.stringify(result.result.outputs)}</code>}
          </div>
        ) : (
          <div className="mcp-result is-bad">
            <CircleX size={14} aria-hidden /> {result.ok ? t("O serviço recusou (HTTP {status})", { status: result.result.status }) : result.error}
            {result.ok && result.result.body && <code className="action-body">{result.result.body}</code>}
          </div>
        ))}
    </div>
  );
}

const BUILTIN_IDS = new Set(BUILTIN_ACTIONS.map((b) => b.id));

function ActionCard({ a, published, onPublished }: { a: ActionPublic; published: boolean; onPublished(): void }) {
  const m = a.manifest;
  const [testing, setTesting] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const notify = useUi((s) => s.notify);
  // As de fábrica já vêm com o app; as que vieram do catálogo já estão lá.
  const canPublish = !BUILTIN_IDS.has(m.id) && a.origin !== "catalog" && !published;
  const publish = async () => {
    if (!window.confirm(t("Publicar “{name}” (versão {v}) no catálogo? Qualquer pessoa vai poder ver a definição e instalar. As credenciais não vão.", { name: m.name, v: m.version }))) return;
    setPublishing(true);
    try {
      await bridge.catalog.publish(m.id);
      notify({ kind: "info", text: t("“{name}” publicada no catálogo.", { name: m.name }) });
      onPublished();
    } catch (err) {
      notify({ kind: "error", text: errorText(err) });
    }
    setPublishing(false);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(m, null, 2));
      notify({ kind: "info", text: t("Definição copiada (sem as credenciais). Quem receber cola em Importar.") });
    } catch (err) {
      notify({ kind: "error", text: errorText(err) });
    }
  };
  const toggleConfirm = (on: boolean) => {
    if (!on && !window.confirm(t("Sem confirmação, o agente usa “{name}” sozinho: o que ele mandar vai direto para {hosts}. Desligar?", { name: m.name, hosts: m.hosts.join(", ") }))) return;
    void useActions.getState().setConfirm(m.id, on);
  };
  return (
    <li className="mcp-card action-card">
      <div className="mcp-card-head">
        <Zap size={15} aria-hidden />
        <strong>{m.name}</strong>
        {a.missing.length ? <span className="action-badge is-missing">{t("falta credencial")}</span> : <span className="action-badge">{t("pronta")}</span>}
        {a.origin === "catalog" && <span className="action-badge is-neutral">{t("do catálogo")}</span>}
        <span className="spacer" />
        <button onClick={() => setTesting((x) => !x)} aria-expanded={testing}>
          {t("Testar")}
        </button>
        {canPublish && (
          <button className="icon-btn" disabled={publishing} onClick={() => void publish()} title={t("Publicar no catálogo")} aria-label={t("Publicar no catálogo")}>
            <Upload size={13} aria-hidden />
          </button>
        )}
        <button className="icon-btn" onClick={() => void copy()} title={t("Copiar a definição para compartilhar")} aria-label={t("Copiar a definição")}>
          <Copy size={13} aria-hidden />
        </button>
        <button
          className="icon-btn"
          onClick={() => window.confirm(t("Remover a Ação “{name}”? As credenciais dela são apagadas e os projetos que usam deixam de usar.", { name: m.name })) && void useActions.getState().remove(m.id)}
          title={t("Remover")}
          aria-label={t("Remover")}
        >
          <Trash2 size={13} aria-hidden />
        </button>
      </div>
      <p className="mcp-card-desc">{m.description}</p>
      <p className="mcp-card-cmd">
        {t("Vai só para")} <code>{m.hosts.join(", ")}</code> · {t("versão {v}", { v: m.version })}
        {m.author ? ` · ${m.author}` : ""}
      </p>
      {m.sends && (
        <label className="check action-confirm">
          <input type="checkbox" checked={a.confirm} onChange={(e) => toggleConfirm(e.target.checked)} />
          <span>{t("Pedir minha confirmação, com o conteúdo, antes de cada uso pelo agente")}</span>
        </label>
      )}
      <Credentials a={a} />
      {testing && <TestRun a={a} />}
    </li>
  );
}

/** O que a Ação faz, antes de instalar: para onde vai, o que pede e o que muda na que já está instalada. */
function ManifestPreview({ m, replacing }: { m: ActionManifest; replacing?: ActionPublic }) {
  const hostsChanged = !!replacing && replacing.manifest.hosts.join(" ") !== m.hosts.join(" ");
  const hadCreds = !!replacing && replacing.manifest.credentials.some((c) => !replacing.missing.includes(c.name));
  return (
    <div className="action-preview">
      <strong>{m.name}</strong>
      <span>{m.description}</span>
      <span>
        {t("Vai só para")} <code>{m.hosts.join(", ")}</code>
      </span>
      <span>{m.credentials.length ? t("Pede: {list}", { list: m.credentials.map((c) => c.label).join(", ") }) : t("Não pede credenciais")}</span>
      <span>{m.sends ? t("Manda algo para fora: o agente pede sua confirmação antes de cada uso.") : t("Só consulta: não manda nada para fora.")}</span>
      {replacing && <span className="field-error">{t("Substitui a “{name}” instalada (versão {v}).", { name: replacing.manifest.name, v: replacing.manifest.version })}</span>}
      {hostsChanged && hadCreds && <span className="field-error">{t("Os endereços mudaram: as credenciais guardadas dela serão apagadas e você preenche de novo.")}</span>}
    </div>
  );
}

/** Colar a definição de uma Ação: antes de instalar, mostra para onde ela vai e o que pede. */
function ImportBox({ onDone }: { onDone(): void }) {
  const [text, setText] = useState("");
  const parsed = useMemo((): { m: ActionManifest } | { error: string } | null => {
    if (!text.trim()) return null;
    try {
      return { m: checkManifest(JSON.parse(text)) };
    } catch (err) {
      return { error: err instanceof SyntaxError ? t("Não é um JSON válido.") : errorText(err) };
    }
  }, [text]);
  const installed = useActions((s) => s.list);
  const install = async () => {
    if (!parsed || !("m" in parsed)) return;
    if (await useActions.getState().install(parsed.m)) onDone();
  };
  const replacing = parsed && "m" in parsed ? installed.find((a) => a.manifest.id === parsed.m.id) : undefined;
  return (
    <section className="mcp-editor" aria-label={t("Importar uma Ação")}>
      <label className="field">
        <span className="field-label">{t("Cole a definição da Ação (JSON)")}</span>
        <textarea className="mono" rows={8} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} autoFocus />
      </label>
      {parsed && "error" in parsed && <p className="field-error">{parsed.error}</p>}
      {parsed && "m" in parsed && <ManifestPreview m={parsed.m} replacing={replacing} />}
      <div className="row">
        <button className="primary" disabled={!parsed || !("m" in parsed)} onClick={() => void install()}>
          {t("Instalar")}
        </button>
        <button onClick={onDone}>{t("Cancelar")}</button>
      </div>
    </section>
  );
}

const CATALOG_PAGE = 50;

/** Um item do catálogo: o resumo, e ao abrir a definição inteira (conferida pelo app) para instalar ou atualizar. */
function CatalogCard({ e }: { e: CatalogEntry }) {
  const installed = useActions((s) => s.list.find((a) => a.manifest.id === e.id));
  const [open, setOpen] = useState<{ manifest: ActionManifest } | { error: string } | "loading" | null>(null);
  const [busy, setBusy] = useState(false);
  const same = installed?.manifest.version === e.version;
  const toggle = async () => {
    if (open) return setOpen(null);
    setOpen("loading");
    try {
      setOpen({ manifest: (await bridge.catalog.get(e.id)).manifest });
    } catch (err) {
      setOpen({ error: errorText(err) });
    }
  };
  const install = async (m: ActionManifest) => {
    setBusy(true);
    if (await useActions.getState().install(m, "catalog")) setOpen(null);
    setBusy(false);
  };
  return (
    <li className="mcp-card action-card">
      <div className="mcp-card-head">
        <Zap size={15} aria-hidden />
        <strong>{e.name}</strong>
        {e.verified ? (
          <span className="action-badge" title={t("A equipe do Malha olhou esta versão.")}>
            <BadgeCheck size={12} aria-hidden /> {t("verificada")}
          </span>
        ) : (
          <span className="action-badge is-neutral" title={t("Ninguém da equipe do Malha olhou esta versão. Confira para onde ela vai antes de instalar.")}>
            {t("não verificada")}
          </span>
        )}
        <span className="spacer" />
        {same ? (
          <span className="muted">{t("instalada")}</span>
        ) : (
          <button onClick={() => void toggle()} aria-expanded={!!open}>
            {installed ? t("Atualizar para {v}", { v: e.version }) : t("Ver e instalar")}
          </button>
        )}
      </div>
      <p className="mcp-card-desc">{e.description}</p>
      <p className="mcp-card-cmd">
        {t("Vai só para")} <code>{e.hosts.join(", ")}</code> · {t("versão {v}", { v: e.version })}
        {e.author ? ` · ${t("por {author} (nome declarado, não conferido)", { author: e.author })}` : ""} · {t("{n} instalações", { n: e.installs })}
        {e.sends ? ` · ${t("manda algo para fora")}` : ""}
      </p>
      {open === "loading" && <p className="muted">{t("Carregando a definição…")}</p>}
      {open && open !== "loading" && "error" in open && <p className="field-error">{open.error}</p>}
      {open && open !== "loading" && "manifest" in open && (
        <div className="action-test">
          <ManifestPreview m={open.manifest} replacing={installed} />
          <div className="row">
            <button className="primary" disabled={busy} onClick={() => void install(open.manifest)}>
              {installed ? t("Atualizar") : t("Instalar")}
            </button>
            <button onClick={() => setOpen(null)}>{t("Cancelar")}</button>
          </div>
        </div>
      )}
    </li>
  );
}

function CatalogTab({ mine, reloadMine }: { mine: CatalogEntry[]; reloadMine(): void }) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<CatalogEntry[]>([]);
  const [page, setPage] = useState(0);
  const [more, setMore] = useState(false);
  const [state, setState] = useState<"loading" | "ok" | { error: string }>("loading");
  const notify = useUi((s) => s.notify);

  const load = useCallback(async (q: string, p: number) => {
    setState("loading");
    try {
      const got = await bridge.catalog.list(q, p);
      setItems((prev) => (p === 0 ? got : [...prev, ...got.filter((g) => !prev.some((x) => x.id === g.id))]));
      setPage(p);
      setMore(got.length >= CATALOG_PAGE);
      setState("ok");
    } catch (err) {
      setState({ error: errorText(err) });
    }
  }, []);
  useEffect(() => {
    const id = setTimeout(() => void load(query, 0), query ? 300 : 0);
    return () => clearTimeout(id);
  }, [query, load]);

  const unpublish = async (e: CatalogEntry) => {
    if (!window.confirm(t("Tirar “{name}” do catálogo? Quem já instalou continua com a sua cópia.", { name: e.name }))) return;
    try {
      await bridge.catalog.unpublish(e.id);
      notify({ kind: "info", text: t("“{name}” saiu do catálogo.", { name: e.name }) });
      reloadMine();
      void load(query, 0);
    } catch (err) {
      notify({ kind: "error", text: errorText(err) });
    }
  };

  return (
    <>
      <p className="muted action-trust">
        {t("Ações que outras pessoas publicaram. O app confere cada definição de novo antes de instalar e ela só vai aos endereços que declara. O selo “verificada” quer dizer que a equipe do Malha olhou aquela versão; o nome do autor é o que a pessoa declarou.")}
      </p>
      <label className="action-search">
        <Search size={14} aria-hidden />
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("Buscar no catálogo")} aria-label={t("Buscar no catálogo")} spellCheck={false} />
      </label>
      {typeof state === "object" ? (
        <p className="field-error">{state.error}</p>
      ) : items.length > 0 ? (
        <>
          <ul className="mcp-list">
            {items.map((e) => (
              <CatalogCard key={e.id} e={e} />
            ))}
          </ul>
          {more && (
            <button disabled={state === "loading"} onClick={() => void load(query, page + 1)}>
              {t("Mostrar mais")}
            </button>
          )}
        </>
      ) : state === "loading" ? (
        <p className="muted">{t("Carregando…")}</p>
      ) : (
        <p className="muted">{query ? t("Nada encontrado para “{q}”.", { q: query }) : t("O catálogo ainda está vazio.")}</p>
      )}

      {mine.length > 0 && (
        <section className="action-mine" aria-label={t("Publicadas por você")}>
          <span className="section-label">{t("Publicadas por você")}</span>
          <ul className="mcp-list">
            {mine.map((e) => (
              <li key={e.id} className="mcp-card action-card">
                <div className="mcp-card-head">
                  <Upload size={14} aria-hidden />
                  <strong>{e.name}</strong>
                  <span className="muted">{t("versão {v}", { v: e.version })}</span>
                  {e.hidden && <span className="action-badge is-missing">{t("escondida pela moderação")}</span>}
                  <span className="spacer" />
                  <span className="muted">{t("{n} instalações", { n: e.installs })}</span>
                  <button onClick={() => void unpublish(e)}>{t("Despublicar")}</button>
                </div>
              </li>
            ))}
          </ul>
          <p className="muted">{t("Para publicar uma versão nova, aumente a versão na definição, importe de novo e publique.")}</p>
        </section>
      )}
    </>
  );
}

export function ActionsView() {
  const list = useActions((s) => s.list);
  const [importing, setImporting] = useState(false);
  const [tab, setTab] = useState<"installed" | "catalog">(() => useUi.getState().actionsTab);
  useEffect(() => useUi.setState({ actionsTab: "installed" }), []);
  const [mine, setMine] = useState<CatalogEntry[]>([]);
  const reloadMine = useCallback(() => {
    bridge.catalog.mine().then(setMine, () => setMine([]));
  }, []);
  useEffect(() => {
    void useActions.getState().load();
    reloadMine();
  }, [reloadMine]);
  const installed = new Set(list.map((a) => a.manifest.id));
  const catalog = BUILTIN_ACTIONS.filter((a) => !installed.has(a.id));

  return (
    <main className="page mcp actions">
      <div className="page-inner">
        <header className="page-head">
          <div>
            <h1>{t("Ações")}</h1>
            <p className="muted">
              {t("Passos prontos que o time usa para falar com serviços de fora: mandar mensagem, avisar, postar. Ligue as Ações de cada projeto no painel do time, na Conversa. Antes de mandar algo para fora, o agente pede sua confirmação com o conteúdo inteiro. As credenciais ficam cifradas neste computador e o agente nunca as vê.")}
            </p>
          </div>
        </header>

        <div className="segmented action-tabs" role="tablist" aria-label={t("Ações")}>
          <button role="tab" aria-selected={tab === "installed"} className={tab === "installed" ? "on" : ""} onClick={() => setTab("installed")}>
            {t("Instaladas")} {list.length > 0 && <span className="muted">{list.length}</span>}
          </button>
          <button role="tab" aria-selected={tab === "catalog"} className={tab === "catalog" ? "on" : ""} onClick={() => setTab("catalog")}>
            {t("Catálogo")}
          </button>
        </div>

        {tab === "catalog" ? (
          <CatalogTab mine={mine} reloadMine={reloadMine} />
        ) : importing ? (
          <ImportBox onDone={() => setImporting(false)} />
        ) : (
          <section className="mcp-presets" aria-label={t("Instalar")}>
            <div className="mcp-presets-head">
              <span className="section-label">{t("Instalar uma Ação")}</span>
              <button onClick={() => setImporting(true)}>
                <Download size={13} aria-hidden /> {t("Importar (colar JSON)")}
              </button>
            </div>
            {catalog.length > 0 ? (
              <div className="mcp-preset-list">
                {catalog.map((m) => (
                  <button key={m.id} className="mcp-preset" onClick={() => void useActions.getState().install(m)}>
                    <strong>{m.name}</strong>
                    <span className="muted">{m.description}</span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="muted">{t("As Ações que vêm com o Malha já estão instaladas.")}</p>
            )}
          </section>
        )}

        {tab === "catalog" ? null : list.length > 0 ? (
          <ul className="mcp-list">
            {list.map((a) => (
              <ActionCard key={a.manifest.id} a={a} published={mine.some((e) => e.id === a.manifest.id && e.version === a.manifest.version)} onPublished={reloadMine} />
            ))}
          </ul>
        ) : (
          !importing && <p className="muted">{t("Nenhuma Ação instalada ainda. Comece por uma das de cima.")}</p>
        )}
      </div>
    </main>
  );
}

/** As Ações que o time de um projeto pode usar (fica com quem conversa com você). */
export function ProjectActions({ value, onChange, busy }: { value: string[]; onChange(next: string[]): void; busy: boolean }) {
  const list = useActions((s) => s.list);
  const loaded = useActions((s) => s.loaded);
  useEffect(() => {
    if (!loaded) void useActions.getState().load();
  }, [loaded]);
  if (!list.length) {
    return (
      <p className="team-hint">
        {t("Nenhuma instalada.")}{" "}
        <button className="link-btn" onClick={() => useUi.getState().setView("actions")}>
          {t("Instalar Ações")}
        </button>
      </p>
    );
  }
  return (
    <div className="team-checks">
      {list.map((a) => (
        <label key={a.manifest.id} title={a.missing.length ? t("Falta preencher as credenciais em Ações") : a.manifest.description}>
          <input type="checkbox" checked={value.includes(a.manifest.id)} disabled={busy || a.missing.length > 0} onChange={(e) => onChange(e.target.checked ? [...value, a.manifest.id] : value.filter((x) => x !== a.manifest.id))} />
          {a.manifest.name}
        </label>
      ))}
    </div>
  );
}
