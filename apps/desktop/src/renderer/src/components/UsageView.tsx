import { RotateCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ProviderPlan, UsageDay } from "../../../shared/api";
import { t } from "../lib/i18n";
import { byModel, compact, dailySeries, planName, resetText, shortDate, totals, windowLabel, windowShort } from "../lib/usageView";
import { useUi } from "../state/ui";
import { useUsage } from "../state/usage";

const PROVIDERS = [
  { key: "claude", name: "Claude", series: "var(--viz-claude)" },
  { key: "codex", name: "Codex", series: "var(--viz-codex)" },
] as const;

/** Só usa as cores de estado quando o limite aperta: quase cheio é um aviso, com o número sempre ao lado. */
const barTone = (pct: number) => (pct >= 90 ? " is-critical" : pct >= 70 ? " is-warning" : "");

function PlanCard({ name, plan, loading }: { name: string; plan: ProviderPlan | undefined; loading: boolean }) {
  return (
    <section className="usage-card" aria-label={t("Plano {name}", { name })}>
      <header className="usage-card-head">
        <h3>{name}</h3>
        {plan?.plan && <span className="chip">{t("Plano {name}", { name: planName(plan.plan) })}</span>}
      </header>
      {!plan ? (
        <p className="muted">{loading ? t("Consultando…") : t("Indisponível.")}</p>
      ) : (
        <>
          {plan.windows.length > 0 && (
            <ul className="limit-list">
              {plan.windows.map((w, i) => (
                <li key={i}>
                  <div className="limit-row">
                    <span>{windowLabel(w)}</span>
                    <strong>{t("{pct}% usado", { pct: Math.round(w.usedPercent) })}</strong>
                  </div>
                  <div className="limit-track" role="img" aria-label={t("{window}: {pct}% usado", { window: windowLabel(w), pct: Math.round(w.usedPercent) })}>
                    <div className={`limit-fill${barTone(w.usedPercent)}`} style={{ width: `${Math.min(100, Math.max(w.usedPercent, 1))}%` }} />
                  </div>
                  <span className="muted limit-reset">{resetText(w.resetsAt)}</span>
                </li>
              ))}
            </ul>
          )}
          {plan.problem && <p className="muted">{plan.problem}</p>}
        </>
      )}
    </section>
  );
}

/** Colunas por dia. Cada assinatura tem o seu gráfico e a sua escala: os números delas são de tamanhos muito diferentes. */
function DailyChart({ rows, color, name }: { rows: UsageDay[]; color: string; name: string }) {
  const series = useMemo(() => dailySeries(rows, 30), [rows]);
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(...series.map((d) => d.tokens), 1);
  const shown = hover !== null ? series[hover]! : null;
  return (
    <figure className="daily-chart" aria-label={t("{name}: tokens por dia nos últimos 30 dias", { name })}>
      <div className="daily-plot" onMouseLeave={() => setHover(null)}>
        {series.map((d, i) => (
          <div key={d.date} className={`daily-slot${hover === i ? " is-hover" : ""}`} onMouseEnter={() => setHover(i)}>
            <div className="daily-bar" style={{ height: d.tokens ? `${Math.max((d.tokens / max) * 100, 2)}%` : 0, background: color }} />
          </div>
        ))}
        {shown && hover !== null && (
          <div className="daily-tip" role="status" style={hover > 22 ? { right: `${((29 - hover) / 30) * 100}%` } : { left: `${((hover + 1) / 30) * 100}%` }}>
            <strong>{shortDate(shown.date)}</strong>
            <span>{t("{n} tokens", { n: compact(shown.tokens) })}</span>
            <span>{shown.responses === 1 ? t("1 resposta") : t("{n} respostas", { n: shown.responses })}</span>
          </div>
        )}
      </div>
      <figcaption className="daily-axis">
        <span>{shortDate(series[0]!.date)}</span>
        <span>{t("até {n} por dia", { n: compact(max) })}</span>
        <span>{t("hoje")}</span>
      </figcaption>
    </figure>
  );
}

function ActivityCard({ name, rows, color }: { name: string; rows: UsageDay[]; color: string }) {
  const week = useMemo(() => totals(rows, 7), [rows]);
  const month = useMemo(() => totals(rows, 30), [rows]);
  const models = useMemo(() => byModel(rows), [rows]);
  return (
    <section className="usage-card" aria-label={t("Consumo {name}", { name })}>
      <header className="usage-card-head">
        <h3>{name}</h3>
      </header>
      <div className="usage-stats">
        <div>
          <span className="usage-stat-label">{t("Últimos 7 dias")}</span>
          <strong className="usage-stat">{compact(week.tokens)}</strong>
          <span className="muted">{t("tokens · {n} respostas", { n: compact(week.responses) })}</span>
        </div>
        <div>
          <span className="usage-stat-label">{t("Últimos 30 dias")}</span>
          <strong className="usage-stat">{compact(month.tokens)}</strong>
          <span className="muted">{t("tokens · {n} respostas", { n: compact(month.responses) })}</span>
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="muted">{t("Nenhum uso registrado neste computador nos últimos 30 dias.")}</p>
      ) : (
        <>
          <DailyChart rows={rows} color={color} name={name} />
          <table className="usage-table">
            <thead>
              <tr>
                <th>{t("Modelo")}</th>
                <th>{t("7 dias")}</th>
                <th>{t("30 dias")}</th>
              </tr>
            </thead>
            <tbody>
              {models.map((m) => (
                <tr key={m.model}>
                  <td className="mono">{m.model}</td>
                  <td>{compact(m.tokens7)}</td>
                  <td>{compact(m.tokens30)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

/** Tela de Uso: quanto do plano já foi e quanto foi consumido na semana e no mês. */
export function UsageView() {
  const plans = useUsage((s) => s.plans);
  const activity = useUsage((s) => s.activity);
  const loadingPlans = useUsage((s) => s.loadingPlans);
  const loadingActivity = useUsage((s) => s.loadingActivity);
  const { loadPlans, loadActivity } = useUsage.getState();

  useEffect(() => {
    void loadPlans();
    void loadActivity();
  }, [loadPlans, loadActivity]);

  const conversations = activity?.conversations ?? [];
  return (
    <main className="page" aria-label={t("Uso")}>
      <div className="page-inner">
        <header className="page-head">
          <div>
            <h1>{t("Uso")}</h1>
            <p className="muted">{t("O que já foi dos limites das suas assinaturas e o que foi consumido neste computador.")}</p>
          </div>
          <button
            disabled={loadingPlans || loadingActivity}
            onClick={() => {
              void loadPlans(true);
              void loadActivity();
            }}
          >
            <RotateCw size={14} aria-hidden /> {t("Atualizar")}
          </button>
        </header>

        <h2>{t("Limites do plano")}</h2>
        <div className="usage-grid">
          {PROVIDERS.map((p) => (
            <PlanCard key={p.key} name={p.name} plan={plans?.[p.key]} loading={loadingPlans} />
          ))}
        </div>
        <p className="muted usage-note">
          {t(
            "Cada plano define as próprias janelas: o Claude tem 5 horas e semana; o Codex varia com o plano (o Free tem 30 dias). Quando o plano não tem limite mensal, o mês aparece só no consumo abaixo.",
          )}
        </p>

        <h2>{t("Consumo")}</h2>
        {!activity ? (
          <p className="muted">{loadingActivity ? t("Lendo os registros…") : t("Indisponível.")}</p>
        ) : (
          <div className="usage-grid">
            {PROVIDERS.map((p) => (
              <ActivityCard key={p.key} name={p.name} rows={activity[p.key]} color={p.series} />
            ))}
          </div>
        )}
        <p className="muted usage-note">
          {t(
            "Contado nos registros do Claude Code e do Codex neste computador, incluindo o uso fora do Malha. Não conta outros computadores nem o chat do claude.ai ou do ChatGPT. Tokens são entrada + saída, sem as leituras de cache.",
          )}
        </p>

        {conversations.length > 0 && (
          <>
            <h2>{t("No Malha")}</h2>
            <section className="usage-card">
              <table className="usage-table">
                <thead>
                  <tr>
                    <th>{t("Agente ou pipeline")}</th>
                    <th>{t("Pedidos em 7 dias")}</th>
                    <th>{t("Pedidos em 30 dias")}</th>
                    <th title={t("Quanto custaria pelo preço da API. Na assinatura, você não paga por pedido; o Codex não informa esse valor.")}>{t("Estimativa em 30 dias")}</th>
                  </tr>
                </thead>
                <tbody>
                  {conversations.map((c) => (
                    <tr key={c.graphId}>
                      <td>{c.name}</td>
                      <td>{c.requests7}</td>
                      <td>{c.requests30}</td>
                      <td>{c.cost30 > 0 ? t("US$ {value}", { value: c.cost30.toFixed(2) }) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </>
        )}
      </div>
    </main>
  );
}

/** Resumo na barra lateral: quanto do plano já foi, um clique abre a tela de Uso. */
export function UsageMini() {
  const plans = useUsage((s) => s.plans);
  const setView = useUi((s) => s.setView);

  useEffect(() => {
    // Com a janela escondida (na bandeja) ninguém está vendo: não consulta; volta a consultar quando ela aparece
    let last = 0;
    const load = () => {
      if (document.hidden || Date.now() - last < 4 * 60_000) return;
      last = Date.now();
      void useUsage.getState().loadPlans();
    };
    load();
    const timer = setInterval(load, 5 * 60_000);
    document.addEventListener("visibilitychange", load);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, []);

  const rows = PROVIDERS.flatMap((p) => {
    const windows = plans?.[p.key].windows.filter((w) => !w.model) ?? [];
    return windows.length ? [{ name: p.name, windows }] : [];
  });
  if (rows.length === 0) return null;
  return (
    <button className="usage-mini" onClick={() => setView("usage")} title={t("Ver limites e consumo")}>
      {rows.map((r) => (
        <span key={r.name} className="usage-mini-row">
          <strong>{r.name}</strong>
          <span>{r.windows.map((w) => `${windowShort(w)} ${Math.round(w.usedPercent)}%`).join(" · ")}</span>
        </span>
      ))}
    </button>
  );
}
