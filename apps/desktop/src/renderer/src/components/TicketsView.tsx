import { CircleCheck, CircleX, ExternalLink, GitPullRequest, RefreshCw, Send, Ticket } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Issue, TicketMode, TicketRecord } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { intlLocale, t } from "../lib/i18n";
import { loadPref, savePref } from "../lib/prefs";
import { useActivities } from "../state/activities";
import { useAgents } from "../state/agents";
import { useCurrentProject } from "../state/projects";
import { useUi } from "../state/ui";
import { showActivity } from "./ActivitiesPanel";
import { AgentAvatar } from "./cosmos/AgentAvatar";

// Ticket → PR: as issues abertas do repositório do projeto. Você marca as que quer, escolhe quem resolve e como sobe:
// cada uma roda numa cópia isolada; no fim o Malha abre o pull request (ou mescla sozinho, se os testes passarem).

const errorText = (err: unknown) => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(err));
const ghProblem = (msg: string) => /GitHub CLI|gh\)|assistente do GitHub/.test(msg);
const normPath = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const samePath = (a: string, b: string) => normPath(a) === normPath(b);
const when = (iso: string) => (iso ? new Date(iso).toLocaleDateString(intlLocale(), { day: "2-digit", month: "short" }) : "");

function Status({ rec }: { rec: TicketRecord }) {
  const live = useActivities((s) => s.list.find((r) => r.runId === rec.runId));
  if (rec.status === "working") {
    return (
      <span className="tk-status is-working">
        <span className="live-dot" aria-hidden /> {t("{agent} trabalhando", { agent: rec.agent })}
        {live && (
          <button className="tl-link" onClick={() => void showActivity(live)}>
            {t("Ver")}
          </button>
        )}
      </span>
    );
  }
  if (rec.status === "merged") {
    return (
      <span className="tk-status is-ok" title={rec.message}>
        <CircleCheck size={13} aria-hidden /> {t("Subiu")}
        {rec.prUrl && (
          <a className="tl-link" href={rec.prUrl} target="_blank" rel="noreferrer">
            {t("PR")} <ExternalLink size={11} aria-hidden />
          </a>
        )}
      </span>
    );
  }
  if (rec.status === "pr") {
    return (
      <span className="tk-status is-pr" title={rec.message}>
        <GitPullRequest size={13} aria-hidden /> {t("PR para revisar")}
        {rec.prUrl && (
          <a className="tl-link" href={rec.prUrl} target="_blank" rel="noreferrer">
            {t("Abrir")} <ExternalLink size={11} aria-hidden />
          </a>
        )}
        <button className="tl-link" onClick={() => useUi.getState().setView("review")}>
          {t("Revisar no Malha")}
        </button>
      </span>
    );
  }
  return (
    <span className="tk-status is-bad" title={rec.message}>
      <CircleX size={13} aria-hidden /> {t("Não terminou")}
      <button className="tl-link" onClick={() => useUi.getState().setView("review")}>
        {t("Ver o que ficou")}
      </button>
    </span>
  );
}

export function TicketsView() {
  const project = useCurrentProject();
  const agents = useAgents((s) => s.agents);
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const [records, setRecords] = useState<Record<number, TicketRecord>>({});
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [agentId, setAgentId] = useState(() => loadPref("malha.tickets.agent"));
  const [mode, setMode] = useState<TicketMode>(() => (loadPref("malha.tickets.mode") === "auto" ? "auto" : "review"));
  const [query, setQuery] = useState("");
  const [label, setLabel] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const repo = project?.repo;

  // Quem pode resolver: agentes que editam arquivos, do projeto ou gerais
  const candidates = agents.filter((a) => a.mode !== "readonly" && (!a.projectId || a.projectId === project?.id));
  const chosen = candidates.find((a) => a.id === agentId);

  const load = useCallback(async () => {
    if (!repo) return;
    setLoading(true);
    setError(null);
    try {
      const [list, recs] = await Promise.all([bridge.tickets.issues(repo), bridge.tickets.list(repo)]);
      setIssues(list);
      setRecords(Object.fromEntries(recs.map((r) => [r.number, r])));
    } catch (err) {
      setError(errorText(err));
      setIssues(null);
    } finally {
      setLoading(false);
    }
  }, [repo]);
  useEffect(() => {
    setPicked(new Set());
    void load();
  }, [load]);
  useEffect(() => void useAgents.getState().load(), []);
  useEffect(
    () =>
      bridge.tickets.onChanged((r) => {
        if (repo && samePath(r.repo, repo)) setRecords((m) => ({ ...m, [r.number]: r }));
      }),
    [repo],
  );

  const labels = useMemo(() => [...new Set((issues ?? []).flatMap((i) => i.labels))].sort(), [issues]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (issues ?? []).filter((i) => (!label || i.labels.includes(label)) && (!q || `#${i.number} ${i.title} ${i.body}`.toLowerCase().includes(q)));
  }, [issues, query, label]);

  const toggle = (n: number) =>
    setPicked((s) => {
      const next = new Set(s);
      if (next.has(n)) next.delete(n);
      else next.add(n);
      return next;
    });

  const send = async () => {
    if (!repo || !picked.size) return;
    setSending(true);
    try {
      const res = await bridge.tickets.start({ repo, numbers: [...picked], mode, ...(chosen ? { agentId: chosen.id } : {}) });
      const ok = res.filter((r) => r.runId).length;
      const failed = res.filter((r) => r.error);
      setPicked(new Set());
      if (ok) useUi.getState().notify({ kind: "info", text: ok === 1 ? t("1 ticket foi para o agente. Acompanhe em Atividades.") : t("{n} tickets foram para o agente. Acompanhe em Atividades.", { n: ok }) });
      if (failed.length) useUi.getState().notify({ kind: "error", text: failed.map((f) => `#${f.number}: ${f.error}`).join(" · ") });
      setRecords({ ...records, ...Object.fromEntries((await bridge.tickets.list(repo)).map((r) => [r.number, r])) });
    } catch (err) {
      useUi.getState().notify({ kind: "error", text: errorText(err) });
    } finally {
      setSending(false);
    }
  };

  if (!project) {
    return (
      <main className="page tickets">
        <div className="page-inner">
          <header className="page-head">
            <div>
              <h1>{t("Tickets")}</h1>
              <p className="muted">{t("As issues do GitHub viram trabalho de um agente, e o resultado chega como pull request.")}</p>
            </div>
          </header>
          <div className="tl-empty">
            <Ticket size={18} aria-hidden />
            <p>{t("Escolha um projeto no topo da barra lateral: os tickets são as issues do repositório dele.")}</p>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="page tickets">
      <div className="page-inner">
        <header className="page-head">
          <div>
            <h1>{t("Tickets")}</h1>
            <p className="muted">{t("Issues abertas de {name}. Marque as que um agente deve resolver: cada uma roda numa cópia isolada e vira um pull request.", { name: project.name })}</p>
          </div>
          <button onClick={() => void load()} disabled={loading} title={t("Atualizar")} aria-label={t("Atualizar")}>
            <RefreshCw size={14} aria-hidden />
          </button>
        </header>

        {error && (
          <div className="tk-problem">
            <p>{error}</p>
            {ghProblem(error) && (
              <button className="primary" onClick={() => useUi.getState().setGithubSetup(true)}>
                {t("Configurar o GitHub")}
              </button>
            )}
          </div>
        )}

        <section className="tk-send" aria-label={t("Mandar para um agente")}>
          <label className="field">
            <span className="field-label">{t("Quem resolve")}</span>
            <div className="row">
              {chosen && <AgentAvatar icon={chosen.icon} size={26} still />}
              <select
                value={chosen?.id ?? ""}
                onChange={(e) => {
                  savePref("malha.tickets.agent", e.target.value);
                  setAgentId(e.target.value);
                }}
              >
                <option value="">{t("Dev do Malha (padrão)")}</option>
                {candidates.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
          </label>
          <fieldset className="tk-modes">
            <legend className="field-label">{t("Quando terminar")}</legend>
            {(
              [
                ["review", t("Abrir um PR para eu revisar"), t("Você revisa (aqui ou no GitHub) e decide se entra.")],
                ["auto", t("Subir sozinho se os testes passarem"), t("Mescla o PR se os testes do projeto rodaram e passaram. Senão, fica aberto para você.")],
              ] as const
            ).map(([m, title, hint]) => (
              <label key={m} className={`tk-mode${mode === m ? " on" : ""}`}>
                <input
                  type="radio"
                  name="tk-mode"
                  checked={mode === m}
                  onChange={() => {
                    savePref("malha.tickets.mode", m);
                    setMode(m);
                  }}
                />
                <span>
                  <strong>{title}</strong>
                  <span className="field-hint">{hint}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <button className="primary tk-go" disabled={!picked.size || sending} onClick={() => void send()}>
            <Send size={14} aria-hidden /> {picked.size === 0 ? t("Marque as issues") : picked.size === 1 ? t("Mandar 1 ticket") : t("Mandar {n} tickets", { n: picked.size })}
          </button>
        </section>

        {issues && (
          <div className="tl-filters">
            <input className="tl-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("Buscar nas issues")} aria-label={t("Buscar")} />
            {labels.length > 0 && (
              <div className="seg" role="group" aria-label={t("Etiqueta")}>
                <button className={!label ? "on" : ""} onClick={() => setLabel(null)}>
                  {t("Todas")}
                </button>
                {labels.slice(0, 8).map((l) => (
                  <button key={l} className={label === l ? "on" : ""} onClick={() => setLabel(l)}>
                    {l}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {issues && shown.length === 0 && (
          <div className="tl-empty">
            <Ticket size={18} aria-hidden />
            <p>{issues.length === 0 ? t("Nenhuma issue aberta neste repositório.") : t("Nada com esse filtro.")}</p>
          </div>
        )}
        {shown.length > 0 && (
          <ul className="tl-list tk-list">
            {shown.map((i) => {
              const rec = records[i.number];
              const busy = rec?.status === "working";
              return (
                <li key={i.number} className={`tk-row${picked.has(i.number) ? " is-picked" : ""}`}>
                  <input type="checkbox" checked={picked.has(i.number)} disabled={busy} onChange={() => toggle(i.number)} aria-label={t("Marcar #{n}", { n: i.number })} />
                  <div className="tk-body">
                    <p className="tk-title">
                      <span className="tk-num">#{i.number}</span> {i.title}
                      {i.labels.map((l) => (
                        <span key={l} className="chip">
                          {l}
                        </span>
                      ))}
                    </p>
                    <p className="tl-meta muted">
                      {i.author && <>{i.author} · </>}
                      {t("atualizada em {when}", { when: when(i.updatedAt) })}
                      {rec?.message && rec.status !== "working" && <> · {rec.message}</>}
                    </p>
                  </div>
                  <div className="tl-side">
                    {rec && <Status rec={rec} />}
                    <a className="tl-link" href={i.url} target="_blank" rel="noreferrer" title={t("Abrir a issue no GitHub")}>
                      <ExternalLink size={12} aria-hidden />
                    </a>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </main>
  );
}
