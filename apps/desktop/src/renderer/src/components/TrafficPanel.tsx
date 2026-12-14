import { Activity, Lock, Pause, Play, Sparkles, Square, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Project } from "../../../shared/api";
import { fixRequest, type SecurityFinding } from "../../../shared/security";
import {
  APP_TYPES,
  applyIdea,
  FUZZ_LISTS,
  FUZZ_MARK,
  FUZZ_MAX,
  fuzzMarks,
  fuzzStrong,
  ideaChange,
  ideaPassed,
  ideasPrompt,
  MASK,
  parseIdeas,
  parseRequestText,
  requestText,
  type AttackIdea,
  type FuzzListId,
  type TrafficDetail,
  type TrafficEntry,
  type TrafficRequest,
  type TrafficResponse,
} from "../../../shared/traffic";
import { bridge } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { t } from "../lib/i18n";
import { useChat } from "../state/chat";
import { useSecurity } from "../state/security";
import { useTraffic } from "../state/traffic";
import { useUi } from "../state/ui";

// A aba Tráfego da sessão: o que o Navegador pediu ao app (só localhost). Dá para ver, reenviar mudando, fazer Fuzz
// num campo e pedir ao líder ideias de ataque de regra de negócio. Tokens, cookies e senhas aparecem como ••••: o
// Malha põe o valor de volta só na hora de mandar, e a IA nunca vê.

type Sub = "view" | "resend" | "fuzz" | "ideas";

const pathOf = (url: string) => {
  try {
    const u = new URL(url);
    return u.pathname + u.search;
  } catch {
    return url;
  }
};

const statusClass = (s: number | null | undefined) => (s === null || s === undefined ? "" : s >= 500 ? "bad" : s >= 400 ? "warn" : "");
const kb = (n: number | null | undefined) => (n === null || n === undefined ? "" : n < 1024 ? `${n} B` : `${(n / 1024).toLocaleString([], { maximumFractionDigits: 1 })} KB`);

const notifyError = (err: unknown) => useUi.getState().notify({ kind: "error", text: errorText(err) });

function ResponseView({ res, compare }: { res: TrafficResponse | null; compare?: TrafficResponse | null }) {
  if (!res) return <p className="muted">{t("Sem resposta ainda.")}</p>;
  const changed = compare && (compare.status !== res.status || Math.abs(compare.size - res.size) > 16);
  return (
    <div className="trf-res">
      <div className="trf-res-head">
        <strong className={`trf-status ${statusClass(res.status)}`}>
          {res.status} {res.statusText}
        </strong>
        <span className="muted">
          {res.ms} ms · {kb(res.size)}
          {res.truncated ? ` · ${t("cortada")}` : ""}
        </span>
        {changed && <span className="muted">· {t("original: {status}, {size}", { status: compare!.status, size: kb(compare!.size) })}</span>}
      </div>
      <pre className="trf-pre">
        {res.headers.map(([k, v]) => `${k}: ${v}`).join("\n")}
        {"\n\n"}
        {res.body || t("(corpo vazio)")}
      </pre>
    </div>
  );
}

/** Um teste que virou achado (aparece na aba Segurança, junto do ZAP e do SonarQube). */
function manualFinding(req: TrafficRequest, res: TrafficResponse | null, title: string, detail: string): SecurityFinding {
  const where = `${req.method} ${pathOf(req.url)}`;
  return {
    id: `traffic:${where}:${title}`.slice(0, 300),
    source: "traffic",
    severity: "high",
    title,
    where,
    detail: `${detail}\nResposta: ${res ? `${res.status} ${res.statusText}` : "sem resposta"}.`,
  };
}

export function TrafficPanel({ project, lead, ask, busy }: { project: Project; lead: string; ask(text: string): void; busy: boolean }) {
  const { recording, entries, loaded } = useTraffic();
  const [filter, setFilter] = useState("");
  const [onlyApp, setOnlyApp] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<TrafficDetail | null>(null);
  const [sub, setSub] = useState<Sub>("view");
  const started = useRef(false);

  // Abrir a aba começa a gravar (uma vez); "Pausar" para.
  useEffect(() => {
    void (async () => {
      if (!useTraffic.getState().loaded) await useTraffic.getState().load();
      if (!started.current && !useTraffic.getState().recording) {
        started.current = true;
        await useTraffic.getState().record(true);
      }
    })().catch(notifyError);
  }, []);

  useEffect(() => {
    setDetail(null);
    if (!selected) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A resposta chega depois do pedido: confere de novo até o pedido terminar.
    const load = () =>
      bridge.traffic
        .detail(selected)
        .then((d) => {
          if (!alive) return;
          setDetail(d);
          if (d.entry.ms === null && !d.entry.error) timer = setTimeout(load, 1000);
        })
        .catch((err) => alive && (setSelected(null), notifyError(err)));
    void load();
    return () => ((alive = false), clearTimeout(timer));
  }, [selected]);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return entries.filter((e) => (!onlyApp || APP_TYPES.has(e.type)) && (!q || `${e.method} ${e.url} ${e.status ?? ""}`.toLowerCase().includes(q))).slice(-300).reverse();
  }, [entries, filter, onlyApp]);

  return (
    <section className="sess-page trf" aria-label={t("Tráfego")}>
      <header className="sess-page-head">
        <Activity size={15} aria-hidden />
        <strong>{t("Tráfego")}</strong>
        <span className="muted">· {t("o que o Navegador da sessão pede ao app")}</span>
        <span className="spacer" />
        <button onClick={() => void useTraffic.getState().record(!recording).catch(notifyError)}>
          {recording ? <Pause size={12} aria-hidden /> : <Play size={12} aria-hidden />} {recording ? t("Pausar") : t("Gravar")}
        </button>
        <button className="quiet" onClick={() => (setSelected(null), void useTraffic.getState().clear().catch(notifyError))} disabled={!entries.length} title={t("Limpar a lista")}>
          <Trash2 size={12} aria-hidden /> {t("Limpar")}
        </button>
      </header>

      <div className="trf-body">
        <div className="trf-list">
          <div className="trf-list-head">
            {recording && <span className="live-dot" aria-hidden />}
            <span className="muted">{recording ? t("Gravando o Navegador da sessão") : t("Pausado")}</span>
          </div>
          <div className="trf-filter">
            <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t("filtrar…")} spellCheck={false} aria-label={t("Filtrar pedidos")} />
            <label className="trf-only" title={t("Esconde imagens, scripts e estilos")}>
              <input type="checkbox" checked={onlyApp} onChange={(e) => setOnlyApp(e.target.checked)} /> {t("só do app")}
            </label>
          </div>
          {shown.length === 0 ? (
            <p className="muted trf-empty">
              {!loaded ? t("Carregando…") : recording ? t("Use o app no Navegador da sessão (só localhost): cada pedido aparece aqui.") : t("Nada gravado. Clique em Gravar e use o app no Navegador.")}
            </p>
          ) : (
            <ul className="trf-rows" role="listbox" aria-label={t("Pedidos gravados")}>
              {shown.map((e: TrafficEntry) => (
                <li key={e.id}>
                  <button role="option" aria-selected={selected === e.id} className={`trf-row${selected === e.id ? " on" : ""}`} onClick={() => setSelected(e.id)} title={e.url}>
                    <span className="trf-method">{e.method}</span>
                    <span className="trf-path mono">{pathOf(e.url)}</span>
                    <span className={`trf-status ${statusClass(e.status)}`}>{e.error ? "×" : (e.status ?? "…")}</span>
                    <span className="muted trf-ms">{e.ms !== null ? `${e.ms} ms` : ""}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="trf-main">
          {!detail ? (
            <div className="trf-placeholder muted">
              <p>{t("Escolha um pedido à esquerda para ver, reenviar mudando, fazer Fuzz ou pedir ideias de ataque.")}</p>
              <p className="field-hint">
                <Lock size={11} aria-hidden /> {t("Tokens, cookies e senhas aparecem como ••••. O Malha põe o valor de volta só ao mandar; a IA nunca vê.")}
              </p>
            </div>
          ) : (
            <>
              <div className="trf-subtabs" role="tablist">
                {(
                  [
                    ["view", t("Ver")],
                    ["resend", t("Reenviar")],
                    ["fuzz", t("Fuzz")],
                    ["ideas", t("O que atacar aqui?")],
                  ] as Array<[Sub, string]>
                ).map(([id, label]) => (
                  <button key={id} role="tab" aria-selected={sub === id} className={`work-tab${sub === id ? " on" : ""}`} onClick={() => setSub(id)}>
                    {id === "ideas" && <Sparkles size={12} aria-hidden />} {label}
                  </button>
                ))}
              </div>
              {sub === "view" && (
                <div className="trf-split">
                  <div className="trf-pane">
                    <span className="secv-label">{t("Pedido")}</span>
                    <pre className="trf-pre">{requestText(detail.request)}</pre>
                  </div>
                  <div className="trf-pane">
                    <span className="secv-label">{t("Resposta")}</span>
                    <ResponseView res={detail.response} />
                  </div>
                </div>
              )}
              {sub === "resend" && <Resend key={detail.entry.id} project={project} detail={detail} lead={lead} ask={ask} busy={busy} />}
              {sub === "fuzz" && <Fuzz key={detail.entry.id} project={project} detail={detail} />}
              {sub === "ideas" && <Ideas key={detail.entry.id} project={project} detail={detail} lead={lead} ask={ask} busy={busy} />}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

// ── Reenviar ─────────────────────────────────────────────────────────────

function Resend({ project, detail, lead, ask, busy }: { project: Project; detail: TrafficDetail; lead: string; ask(text: string): void; busy: boolean }) {
  const [text, setText] = useState(() => requestText(detail.request));
  const [sending, setSending] = useState(false);
  const [history, setHistory] = useState<Array<{ req: TrafficRequest; res: TrafficResponse | null; error?: string; at: string }>>([]);
  const last = history[0];

  const send = async () => {
    let req: TrafficRequest;
    try {
      req = parseRequestText(text);
    } catch (err) {
      return notifyError(err);
    }
    setSending(true);
    try {
      const res = await bridge.traffic.send(project.id, detail.entry.id, req);
      setHistory((h) => [{ req, res, at: new Date().toISOString() }, ...h].slice(0, 20));
    } catch (err) {
      setHistory((h) => [{ req, res: null, error: errorText(err), at: new Date().toISOString() }, ...h].slice(0, 20));
    } finally {
      setSending(false);
    }
  };
  const change = last ? describeChange(detail.request, last.req) : "";
  const finding = last && manualFinding(last.req, last.res, t("Teste manual: {change}", { change: change || t("pedido reenviado") }), `Reenviado pela aba Tráfego (${change || "sem mudança"}).`);

  return (
    <div className="trf-split">
      <div className="trf-pane">
        <span className="secv-label">{t("Pedido · edite e mande")}</span>
        <textarea className="mono trf-edit" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} aria-label={t("Pedido para reenviar")} />
        <div className="secv-row">
          <button className="primary" disabled={sending} onClick={() => void send()}>
            {sending ? t("Mandando…") : t("Mandar")}
          </button>
          <button className="quiet" onClick={() => setText(requestText(detail.request))}>
            {t("Voltar ao original")}
          </button>
        </div>
        <span className="field-hint">
          {t("Deixe {mask} onde quiser o valor original. Só vai para este computador, e o “Nunca atacar” do projeto vale aqui.", { mask: MASK })}
        </span>
        {history.length > 1 && (
          <div className="trf-history">
            <span className="secv-label">{t("Reenvios")}</span>
            {history.slice(1, 8).map((h) => (
              <span key={h.at} className="muted mono">
                {h.res ? h.res.status : "×"} · {describeChange(detail.request, h.req) || t("sem mudança")}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="trf-pane">
        <span className="secv-label">{t("Resposta")}</span>
        {!last ? (
          <p className="muted">{t("Mude o que quiser (um id, um campo, um cabeçalho) e clique em Mandar.")}</p>
        ) : last.error ? (
          <p className="trf-error">{last.error}</p>
        ) : (
          <>
            <ResponseView res={last.res} compare={detail.response} />
            {finding && (
              <div className="secv-row trf-actions">
                <button onClick={() => (useSecurity.getState().addManual(project.id, [finding]), useUi.getState().notify({ kind: "info", text: t("Foi para a lista da aba Segurança.") }))}>{t("Virar achado")}</button>
                <button disabled={busy} onClick={() => ask(fixRequest([finding]))}>
                  {t("Pedir correção ao {lead}", { lead })}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** O que mudou entre o pedido gravado e o reenviado, em poucas palavras. */
function describeChange(a: TrafficRequest, b: TrafficRequest): string {
  const out: string[] = [];
  if (a.method !== b.method) out.push(`${a.method} → ${b.method}`);
  if (a.url !== b.url) out.push(`${pathOf(a.url)} → ${pathOf(b.url)}`);
  const ha = new Map(a.headers.map(([k, v]) => [k.toLowerCase(), v]));
  const hb = new Map(b.headers.map(([k, v]) => [k.toLowerCase(), v]));
  for (const [k] of ha) if (!hb.has(k)) out.push(`sem ${k}`);
  for (const [k, v] of hb) if (ha.get(k) !== v) out.push(`${k}: ${v.length > 40 ? `${v.slice(0, 40)}…` : v}`);
  if (a.body !== b.body) out.push("corpo mudado");
  return out.join(" · ");
}

// ── Fuzz ─────────────────────────────────────────────────────────────────

const LIST_LABEL: Record<FuzzListId, () => string> = {
  sql: () => t("Injeção de SQL"),
  xss: () => t("XSS"),
  paths: () => t("Caminhos de arquivo"),
  numbers: () => t("Números estranhos"),
  commands: () => t("Comandos"),
};

function Fuzz({ project, detail }: { project: Project; detail: TrafficDetail }) {
  const [text, setText] = useState(() => requestText(detail.request));
  const [lists, setLists] = useState<Set<FuzzListId>>(new Set(["sql", "xss"]));
  const area = useRef<HTMLTextAreaElement>(null);
  const fuzz = useTraffic((s) => s.fuzz);
  const running = fuzz && !fuzz.finished;

  const payloads = [...lists].flatMap((l) => FUZZ_LISTS[l]);
  let marks = 0;
  try {
    marks = fuzzMarks(parseRequestText(text));
  } catch {
    marks = 0;
  }
  const mark = () => {
    const el = area.current;
    if (!el || el.selectionStart === el.selectionEnd) return useUi.getState().notify({ kind: "info", text: t("Selecione o valor que o Fuzz vai trocar (ex.: o número do CEP).") });
    const { selectionStart: a, selectionEnd: b } = el;
    setText(text.slice(0, a) + FUZZ_MARK + text.slice(a, b) + FUZZ_MARK + text.slice(b));
  };
  const run = async () => {
    let req: TrafficRequest;
    try {
      req = parseRequestText(text);
    } catch (err) {
      return notifyError(err);
    }
    const n = Math.min(payloads.length, FUZZ_MAX);
    const ok = window.confirm(
      t("Mandar {n} pedidos para {path}?\n\nCada um troca o trecho marcado por um valor de ataque. Pode criar, mudar ou apagar dados do app: use só com dados de teste.", { n, path: pathOf(req.url) }),
    );
    if (!ok) return;
    try {
      useTraffic.getState().setFuzz(null);
      const runId = await bridge.traffic.fuzz(project.id, detail.entry.id, req, payloads);
      useTraffic.getState().setFuzz({ runId, done: 0, total: n, rows: [], finished: false });
    } catch (err) {
      notifyError(err);
    }
  };

  return (
    <div className="trf-split">
      <div className="trf-pane">
        <span className="secv-label">{t("Pedido · marque o campo com §")}</span>
        <textarea ref={area} className="mono trf-edit" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} aria-label={t("Pedido para o Fuzz")} />
        <div className="secv-row">
          <button onClick={mark}>{t("Marcar seleção")}</button>
          <span className="field-hint">{marks > 0 ? t("{n} campo(s) marcado(s)", { n: marks }) : marks < 0 ? t("falta fechar um §") : t("selecione um valor e clique em Marcar")}</span>
        </div>
        <span className="secv-label">{t("Listas")}</span>
        <div className="trf-lists">
          {(Object.keys(FUZZ_LISTS) as FuzzListId[]).map((id) => (
            <label key={id} className="trf-check">
              <input type="checkbox" checked={lists.has(id)} onChange={(e) => setLists((s) => (e.target.checked ? new Set([...s, id]) : new Set([...s].filter((x) => x !== id))))} />
              {LIST_LABEL[id]()} <span className="muted">· {FUZZ_LISTS[id].length}</span>
            </label>
          ))}
        </div>
        <p className="secv-lock">
          <Lock size={13} aria-hidden />
          {t("Pede confirmação antes de mandar. Só para este computador; o “Nunca atacar” vale.")}
        </p>
        <div className="secv-row">
          {running ? (
            <button onClick={() => void bridge.traffic.stopFuzz(fuzz.runId)}>
              <Square size={11} aria-hidden /> {t("Parar")}
            </button>
          ) : (
            <button className="primary" disabled={marks <= 0 || !payloads.length} onClick={() => void run()}>
              {t("Rodar Fuzz · {n} valores", { n: Math.min(payloads.length, FUZZ_MAX) })}
            </button>
          )}
        </div>
      </div>
      <div className="trf-pane">
        <span className="secv-label">
          {fuzz ? t("Resultados · {done} de {total}", { done: fuzz.done, total: fuzz.total }) : t("Resultados")}
          {fuzz?.error ? ` · ${fuzz.error}` : ""}
        </span>
        {!fuzz ? (
          <p className="muted">{t("O que fugir do normal aparece primeiro: erro 500, erro de banco, texto devolvido sem escapar, resposta lenta.")}</p>
        ) : (
          <table className="trf-table">
            <thead>
              <tr>
                <th>{t("Valor")}</th>
                <th>{t("Código")}</th>
                <th>ms</th>
                <th>{t("O que mudou")}</th>
              </tr>
            </thead>
            <tbody>
              {fuzz.rows.slice(0, 200).map((r, i) => (
                <tr key={`${r.payload}-${i}`} className={fuzzStrong(r) ? "strong" : ""}>
                  <td className="mono">{r.payload || t("(vazio)")}</td>
                  <td className={`trf-status ${statusClass(r.status)}`}>{r.status ?? "×"}</td>
                  <td className="muted">{r.ms}</td>
                  <td>{r.flags.join(" · ") || <span className="muted">{t("igual ao original")}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

// ── O que atacar aqui? ───────────────────────────────────────────────────

interface IdeaResult {
  status: number | null;
  passed: boolean;
  error?: string;
  res: TrafficResponse | null;
  req: TrafficRequest;
}

function Ideas({ project, detail, lead, ask, busy }: { project: Project; detail: TrafficDetail; lead: string; ask(text: string): void; busy: boolean }) {
  const [askedAt, setAskedAt] = useState<number | null>(null);
  const messages = useChat((s) => s.messages);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [results, setResults] = useState<Record<number, IdeaResult>>({});
  const [running, setRunning] = useState(false);
  // A resposta do líder com o bloco de ideias, depois do pedido (a mais nova).
  const ideas = useMemo(() => {
    if (askedAt === null) return null;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!;
      if (m.seq <= askedAt) break;
      if (m.role === "assistant") {
        const found = parseIdeas(m.text);
        if (found) return found;
      }
    }
    return null;
  }, [messages, askedAt]);
  useEffect(() => setPicked(new Set(ideas?.map((_, i) => i) ?? [])), [ideas]);

  const request = () => {
    setAskedAt(messages.at(-1)?.seq ?? 0);
    setResults({});
    ask(ideasPrompt(detail));
  };
  const run = async () => {
    if (!ideas) return;
    const list = [...picked].sort((a, b) => a - b);
    const ok = window.confirm(t("Rodar {n} teste(s) em {path}?\n\nSão pedidos de verdade para o app (podem mudar dados). Use só com dados de teste.", { n: list.length, path: pathOf(detail.request.url) }));
    if (!ok) return;
    setRunning(true);
    for (const i of list) {
      const req = applyIdea(detail.request, ideas[i]!);
      try {
        const res = await bridge.traffic.send(project.id, detail.entry.id, req);
        setResults((r) => ({ ...r, [i]: { status: res.status, passed: ideaPassed(ideas[i]!, res.status), res, req } }));
      } catch (err) {
        setResults((r) => ({ ...r, [i]: { status: null, passed: ideaPassed(ideas[i]!, null), error: errorText(err), res: null, req } }));
      }
    }
    setRunning(false);
  };
  const failed = ideas ? Object.entries(results).filter(([, r]) => !r.passed && !r.error) : [];
  const findings = failed.map(([i, r]) => {
    const idea = ideas![Number(i)]!;
    return manualFinding(r.req, r.res, idea.title, `${idea.why}\nMudança: ${ideaChange(idea) || "nenhuma"}. Esperado: ${idea.expect === "blocked" ? "o app recusar" : "o app aceitar"}.`);
  });

  return (
    <div className="trf-ideas">
      <div className="secv-row">
        <button className="primary" disabled={busy} onClick={request}>
          <Sparkles size={12} aria-hidden /> {askedAt === null ? t("Pedir ideias ao {lead}", { lead }) : t("Pedir de novo")}
        </button>
        <span className="field-hint">
          <Lock size={11} aria-hidden /> {t("Vai o pedido e a resposta com tokens, cookies e senhas como ••••. Nada roda sem você marcar e confirmar.")}
        </span>
      </div>
      {askedAt !== null && !ideas && <p className="muted">{busy ? t("{lead} está lendo o pedido…", { lead }) : t("Esperando a resposta do {lead} na Conversa…", { lead })}</p>}
      {ideas && ideas.length === 0 && <p className="muted">{t("O {lead} não sugeriu testes para este pedido.", { lead })}</p>}
      {ideas && ideas.length > 0 && (
        <>
          <ul className="trf-idea-list">
            {ideas.map((idea: AttackIdea, i) => {
              const r = results[i];
              return (
                <li key={i} className={`trf-idea${r && !r.passed ? " bad" : ""}`}>
                  <label className="trf-check">
                    <input type="checkbox" checked={picked.has(i)} onChange={(e) => setPicked((s) => (e.target.checked ? new Set([...s, i]) : new Set([...s].filter((x) => x !== i))))} />
                    <strong>{idea.title}</strong>
                  </label>
                  {idea.why && <span className="muted">{idea.why}</span>}
                  <span className="mono trf-idea-change">{ideaChange(idea) || t("sem mudança")}</span>
                  <span className="trf-idea-result">
                    <span className="muted">{t("Esperado: {what}", { what: idea.expect === "blocked" ? t("recusar (4xx)") : t("aceitar (2xx)") })}</span>
                    {r && (r.error ? <span className="trf-error">{r.error}</span> : <strong className={r.passed ? "" : "trf-bad"}>{r.passed ? t("ok · {status}", { status: r.status ?? "—" }) : t("problema · respondeu {status}", { status: r.status ?? "—" })}</strong>)}
                  </span>
                </li>
              );
            })}
          </ul>
          <div className="secv-row">
            <button disabled={running || picked.size === 0} onClick={() => void run()}>
              {running ? t("Rodando…") : t("Rodar os {n} marcados", { n: picked.size })}
            </button>
            {findings.length > 0 && (
              <>
                <button onClick={() => (useSecurity.getState().addManual(project.id, findings), useUi.getState().notify({ kind: "info", text: t("Foi para a lista da aba Segurança.") }))}>
                  {findings.length === 1 ? t("Virar achado") : t("Virar {n} achados", { n: findings.length })}
                </button>
                <button disabled={busy} onClick={() => ask(fixRequest(findings))}>
                  {t("Pedir correção ao {lead}", { lead })}
                </button>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
