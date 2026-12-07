import { CircleCheck, CircleX, Pencil, Plug, Plus, Search, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { McpServerInput, McpServerPublic, McpToolInfo } from "../../../shared/api";
import { MCP_GROUPS, MCP_PRESETS } from "../../../shared/mcp";
import { t } from "../lib/i18n";
import { useMcp } from "../state/mcp";

// Ferramentas externas (servidores MCP): programas no seu computador (ou endereços) que dão novos poderes aos agentes:
// navegador, banco de dados, arquivos de outra pasta, sistemas da empresa. Cada agente liga as que usa.

type Row = { key: string; value: string; saved: boolean };

function KeyValues({ label, hint, rows, onChange, secretWord }: { label: string; hint: string; rows: Row[]; onChange(rows: Row[]): void; secretWord: string }) {
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <span className="field-hint">{hint}</span>
      {rows.map((r, i) => (
        <div key={i} className="row mcp-kv">
          <input value={r.key} onChange={(e) => onChange(rows.map((x, k) => (k === i ? { ...x, key: e.target.value } : x)))} placeholder={t("NOME")} spellCheck={false} aria-label={t("Nome")} />
          <input
            type="password"
            value={r.value}
            onChange={(e) => onChange(rows.map((x, k) => (k === i ? { ...x, value: e.target.value } : x)))}
            placeholder={r.saved ? t("guardado (deixe vazio para manter)") : secretWord}
            spellCheck={false}
            aria-label={t("Valor")}
          />
          <button className="icon-btn" onClick={() => onChange(rows.filter((_, k) => k !== i))} aria-label={t("Tirar")}>
            <X size={13} aria-hidden />
          </button>
        </div>
      ))}
      <button className="mcp-add-kv" onClick={() => onChange([...rows, { key: "", value: "", saved: false }])}>
        <Plus size={13} aria-hidden /> {t("Adicionar")}
      </button>
    </div>
  );
}

export function McpEditor({ initial, onDone }: { initial: McpServerPublic | (McpServerInput & { hint?: string }); onDone(): void }) {
  const editing = "createdAt" in initial;
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description ?? "");
  const [transport, setTransport] = useState<"stdio" | "http">(initial.transport);
  const [command, setCommand] = useState(initial.command ?? "");
  const [args, setArgs] = useState((initial.args ?? []).join("\n"));
  const [url, setUrl] = useState(initial.url ?? "");
  const missing = editing ? ((initial as McpServerPublic).missingKeys ?? []) : [];
  const [env, setEnv] = useState<Row[]>(editing ? (initial as McpServerPublic).envKeys.map((key) => ({ key, value: "", saved: !missing.includes(key) })) : [...((initial as McpServerInput).env ?? []).map((r) => ({ key: r.key, value: r.value ?? "", saved: false }))]);
  const [headers, setHeaders] = useState<Row[]>(editing ? (initial as McpServerPublic).headerKeys.map((key) => ({ key, value: "", saved: !missing.includes(key) })) : [...((initial as McpServerInput).headers ?? []).map((r) => ({ key: r.key, value: r.value ?? "", saved: false }))]);
  const error = useMcp((s) => s.error);
  const save = async () => {
    const input: McpServerInput = {
      ...(editing ? { id: (initial as McpServerPublic).id } : {}),
      name,
      description,
      transport,
      ...(transport === "stdio" ? { command, args: args.split(/\r?\n/).map((a) => a.trim()).filter(Boolean), env: env.filter((r) => r.key.trim()).map((r) => ({ key: r.key.trim(), ...(r.value ? { value: r.value } : {}) })) } : {}),
      ...(transport === "http" ? { url, headers: headers.filter((r) => r.key.trim()).map((r) => ({ key: r.key.trim(), ...(r.value ? { value: r.value } : {}) })) } : {}),
    };
    if (await useMcp.getState().save(input)) onDone();
  };
  return (
    <section className="mcp-editor" aria-label={t("Ferramenta externa")}>
      {"hint" in initial && initial.hint && <p className="note">{initial.hint}</p>}
      <div className="mcp-grid">
        <label className="field">
          <span className="field-label">{t("Nome")}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("Banco da loja")} autoFocus />
        </label>
        <label className="field">
          <span className="field-label">{t("Para que serve (o agente lê isto)")}</span>
          <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t("Consultar pedidos e clientes")} />
        </label>
      </div>
      <div className="seg" role="radiogroup" aria-label={t("Como ela roda")}>
        <button role="radio" aria-checked={transport === "stdio"} className={transport === "stdio" ? "on" : ""} onClick={() => setTransport("stdio")}>
          {t("Programa no computador")}
        </button>
        <button role="radio" aria-checked={transport === "http"} className={transport === "http" ? "on" : ""} onClick={() => setTransport("http")}>
          {t("Endereço (HTTP)")}
        </button>
      </div>
      {transport === "stdio" ? (
        <>
          <div className="mcp-grid">
            <label className="field">
              <span className="field-label">{t("Comando")}</span>
              <input className="mono" value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npx" spellCheck={false} />
            </label>
            <label className="field">
              <span className="field-label">{t("Argumentos (um por linha)")}</span>
              <textarea className="mono" rows={3} value={args} onChange={(e) => setArgs(e.target.value)} placeholder={"-y\n@modelcontextprotocol/server-memory"} spellCheck={false} />
            </label>
          </div>
          <KeyValues
            label={t("Variáveis de ambiente")}
            hint={t("Chaves e senhas que a ferramenta pede. Ficam cifradas neste computador e nunca voltam para a tela.")}
            rows={env}
            onChange={setEnv}
            secretWord={t("valor")}
          />
        </>
      ) : (
        <>
          <label className="field">
            <span className="field-label">{t("Endereço")}</span>
            <input className="mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://mcp.exemplo.com/mcp" spellCheck={false} />
          </label>
          <KeyValues label={t("Cabeçalhos")} hint={t("Ex.: Authorization com Bearer e a sua chave. Ficam cifrados neste computador.")} rows={headers} onChange={setHeaders} secretWord={t("Bearer …")} />
        </>
      )}
      {error && <p className="field-error">{error}</p>}
      <div className="row">
        <button className="primary" disabled={!name.trim()} onClick={() => void save()}>
          {editing ? t("Salvar") : t("Adicionar a ferramenta")}
        </button>
        <button onClick={onDone}>{t("Cancelar")}</button>
      </div>
    </section>
  );
}

function ServerCard({ s, onEdit }: { s: McpServerPublic; onEdit(): void }) {
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: true; tools: McpToolInfo[] } | { ok: false; error: string } | null>(null);
  const test = async () => {
    setTesting(true);
    setResult(await useMcp.getState().test(s.id));
    setTesting(false);
  };
  return (
    <li className="mcp-card">
      <div className="mcp-card-head">
        <Plug size={15} aria-hidden />
        <strong>{s.name}</strong>
        <code className="muted">mcp__{s.id}</code>
        <span className="spacer" />
        <button onClick={() => void test()} disabled={testing}>
          {testing ? t("Testando…") : t("Testar")}
        </button>
        <button className="icon-btn" onClick={onEdit} title={t("Editar")} aria-label={t("Editar")}>
          <Pencil size={13} aria-hidden />
        </button>
        <button
          className="icon-btn"
          onClick={() => window.confirm(t("Apagar a ferramenta “{name}”? Os agentes que usam deixam de usar.", { name: s.name })) && void useMcp.getState().remove(s.id)}
          title={t("Apagar")}
          aria-label={t("Apagar")}
        >
          <Trash2 size={13} aria-hidden />
        </button>
      </div>
      {s.description && <p className="mcp-card-desc">{s.description}</p>}
      {s.missingKeys?.length ? (
        <p className="field-error">
          {t("Veio de um pacote: preencha {keys} (Editar) antes de usar.", { keys: s.missingKeys.join(", ") })}
        </p>
      ) : null}
      <p className="mcp-card-cmd mono">{s.transport === "stdio" ? [s.command, ...(s.args ?? [])].join(" ") : s.url}</p>
      {(s.envKeys.length > 0 || s.headerKeys.length > 0) && (
        <p className="muted mcp-card-keys">
          {t("Guardado cifrado: {keys}", { keys: [...s.envKeys, ...s.headerKeys].join(", ") })}
          {s.unencrypted && <span className="field-error"> · {t("sem cofre no sistema: guardado sem cifra")}</span>}
        </p>
      )}
      {result &&
        (result.ok ? (
          <div className="mcp-result is-ok">
            <CircleCheck size={14} aria-hidden /> {result.tools.length === 1 ? t("Funcionando: 1 ferramenta") : t("Funcionando: {n} ferramentas", { n: result.tools.length })}
            <ul>
              {result.tools.slice(0, 30).map((tool) => (
                <li key={tool.name}>
                  <code>{tool.name}</code>
                  {tool.description && <span className="muted"> · {tool.description}</span>}
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="mcp-result is-bad">
            <CircleX size={14} aria-hidden /> {result.error}
          </div>
        ))}
    </li>
  );
}

export function McpView() {
  const list = useMcp((s) => s.list);
  const [editing, setEditing] = useState<McpServerPublic | (McpServerInput & { hint?: string }) | null>(null);
  const [query, setQuery] = useState("");
  useEffect(() => void useMcp.getState().load(), []);
  const plain = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const q = plain(query.trim());
  const shown = MCP_PRESETS.filter((p) => !q || plain(`${t(p.name)} ${t(p.description)} ${p.name}`).includes(q));

  return (
    <main className="page mcp">
      <div className="page-inner">
        <header className="page-head">
          <div>
            <h1>{t("Ferramentas externas")}</h1>
            <p className="muted">
              {t("Servidores MCP dão novos poderes aos agentes: navegador, banco de dados, arquivos de outra pasta, sistemas da empresa. Rodam no seu computador, sem custo extra. Cada agente liga as que usa (em Agentes → Editar, ou no painel da etapa).")}
            </p>
          </div>
        </header>

        {editing ? (
          <McpEditor key={"id" in editing ? editing.id : editing.name} initial={editing} onDone={() => setEditing(null)} />
        ) : (
          <section className="mcp-presets" aria-label={t("Adicionar")}>
            <div className="mcp-presets-head">
              <span className="section-label">{t("Adicionar uma ferramenta")}</span>
              <label className="mcp-search">
                <Search size={13} aria-hidden />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("Procurar: banco, GitHub, Figma…")} aria-label={t("Procurar ferramenta")} />
              </label>
            </div>
            {MCP_GROUPS.map((g) => {
              const items = shown.filter((p) => p.group === g);
              if (!items.length) return null;
              return (
                <div key={g} className="mcp-group">
                  <span className="mcp-group-label">{t(g)}</span>
                  <div className="mcp-preset-list">
                    {items.map((p) => (
                      <button key={p.key} className="mcp-preset" onClick={() => setEditing({ name: t(p.name), ...p.input, ...(p.needs ? { hint: t(p.needs) } : {}) })}>
                        <strong>{t(p.name)}</strong>
                        <span className="muted">{t(p.description)}</span>
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
            {shown.length === 0 && <p className="muted">{t("Nada com esse nome. Use “Outro programa” ou “Endereço” com o que a documentação do servidor indica.")}</p>}
            <p className="field-hint">{t("Os pacotes mudam com o tempo: se um não funcionar, confira o comando na documentação do servidor.")}</p>
          </section>
        )}

        {list.length > 0 ? (
          <ul className="mcp-list">
            {list.map((s) => (
              <ServerCard key={s.id} s={s} onEdit={() => setEditing(s)} />
            ))}
          </ul>
        ) : (
          !editing && <p className="muted">{t("Nenhuma ferramenta ainda. Comece por uma das sugestões acima.")}</p>
        )}
      </div>
    </main>
  );
}

/** A escolha das ferramentas externas de um agente ou etapa. */
export function McpPicker({ value, onChange, inherited }: { value: string[]; onChange(next: string[]): void; inherited?: string[] }) {
  const list = useMcp((s) => s.list);
  useEffect(() => void useMcp.getState().load(), []);
  if (!list.length) {
    return <span className="field-hint">{t("Nenhuma ferramenta cadastrada. Cadastre em Ferramentas (barra lateral).")}</span>;
  }
  return (
    <div className="mcp-picker">
      {list.map((s) => {
        const fromAgent = inherited?.includes(s.id);
        const on = fromAgent || value.includes(s.id);
        return (
          <label key={s.id} className={`check${fromAgent ? " is-inherited" : ""}`} title={fromAgent ? t("Ligada no agente") : s.description}>
            <input type="checkbox" checked={on} disabled={fromAgent} onChange={(e) => onChange(e.target.checked ? [...value, s.id] : value.filter((x) => x !== s.id))} />
            <span>
              <strong>{s.name}</strong>
              {s.description && <span className="field-hint">{s.description}</span>}
            </span>
          </label>
        );
      })}
    </div>
  );
}
