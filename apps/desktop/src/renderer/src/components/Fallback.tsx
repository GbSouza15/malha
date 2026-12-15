import { ArrowLeftRight, ChevronDown, ChevronUp } from "lucide-react";
import { useEffect, useState } from "react";
import type { FallbackMode, FallbackState, PlanWindow, Provider, ProviderPlan } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { intlLocale, t } from "../lib/i18n";
import { useSettings } from "../state/settings";
import { useUi } from "../state/ui";
import { useUsage } from "../state/usage";
import { Segmented, Toggle } from "./controls";

// Modelo reserva: o que fazer quando o plano de uma fonte de IA acaba, a troca em vigor e o aviso na conversa.

const NAMES = (): Record<Provider, string> => ({ "claude-code": "Claude Code", codex: "Codex", api: t("API key da Anthropic") });
const SUB = (): Record<Provider, string> => ({
  "claude-code": t("seu plano do Claude"),
  codex: t("seu plano do ChatGPT"),
  api: t("cobra por uso · pergunta sempre antes de usar"),
});

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString(intlLocale(), { hour: "2-digit", minute: "2-digit" });

/** A janela de 5 horas (ou a mais apertada) de um plano. */
function mainWindow(plan: ProviderPlan | undefined): PlanWindow | null {
  const ws = (plan?.windows ?? []).filter((w) => !w.model);
  return ws.find((w) => w.minutes === 300) ?? ws.sort((a, b) => b.usedPercent - a.usedPercent)[0] ?? null;
}

function planLine(plan: ProviderPlan | undefined): { text: string; full: boolean } {
  if (!plan) return { text: t("lendo…"), full: false };
  if (!plan.available || !plan.signedIn) return { text: t("não conectado"), full: false };
  const w = mainWindow(plan);
  if (!w) return { text: t("conectado"), full: false };
  const span = w.minutes === 300 ? t("5 h") : w.minutes === 10080 ? t("semana") : w.minutes === 43200 ? t("30 dias") : t("janela");
  if (w.usedPercent >= 100) return { text: w.resetsAt ? t("limite de {span} atingido · libera às {at}", { span, at: hhmm(w.resetsAt) }) : t("limite de {span} atingido", { span }), full: true };
  return { text: t("{n}% da janela de {span}", { n: Math.round(w.usedPercent), span }), full: false };
}

/** A troca em vigor (o plano acabou e outra fonte continua). */
export function useFallbackState(): FallbackState | null {
  const [state, setState] = useState<FallbackState | null>(null);
  useEffect(() => {
    let alive = true;
    void bridge.run
      .fallback()
      .then((s) => alive && setState(s))
      .catch(() => undefined);
    const off = bridge.run.onFallback(setState);
    return () => {
      alive = false;
      off();
    };
  }, []);
  return state;
}

/** Time › Se o plano acabar. Vale para todos os projetos (é da fonte de IA). */
export function FallbackCard({ busy }: { busy: boolean }) {
  const settings = useSettings((s) => s.settings);
  const update = useSettings((s) => s.update);
  const plans = useUsage((s) => s.plans);
  const state = useFallbackState();
  useEffect(() => void useUsage.getState().loadPlans(), []);
  if (!settings) return null;
  const fb = settings.fallback;
  const save = (patch: Partial<typeof fb>) => void update({ fallback: patch });
  const move = (i: number, by: -1 | 1) => {
    const order = [...fb.order];
    const j = i + by;
    if (j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j]!, order[i]!];
    save({ order });
  };
  const planOf = (p: Provider) => (p === "claude-code" ? plans?.claude : p === "codex" ? plans?.codex : undefined);
  const tagOf = (p: Provider) => {
    if (state?.to === p) return <span className="fb-tag">{t("em uso agora")}</span>;
    if (p === "api") return settings.hasApiKey ? null : <span className="fb-tag muted">{t("sem chave")}</span>;
    const line = planLine(planOf(p));
    if (line.full) return <span className="fb-tag warn">{line.text}</span>;
    if (planOf(p) && (!planOf(p)!.available || !planOf(p)!.signedIn)) return <span className="fb-tag muted">{t("não conectado")}</span>;
    return null;
  };
  return (
    <>
      <div className="secv-card team-work-card">
        <strong>{t("Se o plano acabar")}</strong>
        <span className="field-hint">{t("Vale para o Claude e para os agentes do time, em todos os projetos. Só as fontes que você já conectou.")}</span>
        <Segmented<FallbackMode>
          label={t("Se o plano acabar")}
          value={fb.mode}
          options={[
            ["auto", t("Troca sozinho")],
            ["ask", t("Pergunta antes")],
            ["stop", t("Para e avisa")],
          ]}
          onChange={(mode) => !busy && save({ mode })}
        />
        <ol className="fb-order" aria-label={t("Quem assume, em ordem")}>
          {fb.order.map((p, i) => (
            <li key={p}>
              <span className="fb-n">{i + 1}</span>
              <span className="fb-name">
                <span>{NAMES()[p]}</span>
                <span className="field-hint">{SUB()[p]}</span>
              </span>
              {tagOf(p)}
              <button className="icon-btn" disabled={busy || i === 0} onClick={() => move(i, -1)} aria-label={t("Subir {name}", { name: NAMES()[p] })} title={t("Subir")}>
                <ChevronUp size={14} aria-hidden />
              </button>
              <button className="icon-btn" disabled={busy || i === fb.order.length - 1} onClick={() => move(i, 1)} aria-label={t("Descer {name}", { name: NAMES()[p] })} title={t("Descer")}>
                <ChevronDown size={14} aria-hidden />
              </button>
            </li>
          ))}
        </ol>
        <Toggle label={t("Voltar ao primeiro quando o limite liberar")} hint={t("No próximo pedido depois da hora em que libera, sem interromper o que estiver rodando.")} checked={fb.backToFirst} disabled={busy} onChange={(backToFirst) => save({ backToFirst })} />
        <Toggle label={t("Trocar também quando a fonte cair")} hint={t("Erro de sobrecarga ou fora do ar.")} checked={fb.onOutage} disabled={busy} onChange={(onOutage) => save({ onOutage })} />
        <p className="team-hint">{t("Quem assume recebe a conversa resumida, vê o que já mudou e usa a mesma cópia do projeto. As permissões não mudam. No Codex, o time não é chamado: ele faz sozinho.")}</p>
      </div>
      <div className="secv-card team-work-card">
        <strong>{t("Uso dos planos")}</strong>
        <span className="field-hint">{t("O que cada ferramenta informa.")}</span>
        <dl className="fb-plans">
          <dt>Claude Code</dt>
          <dd className={planLine(plans?.claude).full ? "warn" : undefined}>{planLine(plans?.claude).text}</dd>
          <dt>Codex</dt>
          <dd className={planLine(plans?.codex).full ? "warn" : undefined}>{planLine(plans?.codex).text}</dd>
          <dt>{t("API key")}</dt>
          <dd>{settings.hasApiKey ? t("conectada · cobra por uso") : t("sem chave")}</dd>
        </dl>
      </div>
    </>
  );
}

/** Na conversa: a troca de fonte, no ponto em que aconteceu. */
export function FallbackNotice({ text }: { text: string }) {
  return (
    <div className="fb-notice" role="status">
      <ArrowLeftRight size={14} aria-hidden />
      <span>{text}</span>
    </div>
  );
}

/** Acima da caixa de mensagem enquanto a troca vale: quem está no lugar de quem, até quando, e como voltar. */
export function FallbackBanner() {
  const state = useFallbackState();
  if (!state) return null;
  const until = state.until ? t(" até {at}", { at: hhmm(state.until) }) : "";
  return (
    <div className="fb-banner" role="status">
      <ArrowLeftRight size={14} aria-hidden />
      <span>{t("{to} no lugar do {from}{until}", { to: NAMES()[state.to], from: NAMES()[state.from], until })}</span>
      <span className="spacer" />
      <button className="link-btn" onClick={() => void bridge.run.resetFallback()}>
        {t("Voltar ao {from} agora", { from: NAMES()[state.from] })}
      </button>
      <button className="link-btn" onClick={() => useUi.getState().setProjectOpen(true)}>
        {t("Configurar")}
      </button>
    </div>
  );
}
