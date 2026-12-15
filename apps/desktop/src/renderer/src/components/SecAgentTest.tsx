import { AlertTriangle, Bug, Check, FileText, RotateCcw, Square } from "lucide-react";
import { useEffect, useState } from "react";
import type { Project } from "../../../shared/api";
import { bySecSeverity, fixFromTest, isFinalItem, OWASP, SEVERITY_NAME, type SecAsk, type SecItemState, type SecMode, type SecTest, type SecTestFinding } from "../../../shared/secAgent";
import { bridge } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { t } from "../lib/i18n";
import { useChat } from "../state/chat";
import { isLive, useSecAgent } from "../state/secAgent";
import { useSettings } from "../state/settings";
import { useUi } from "../state/ui";
import { Segmented } from "./controls";

// O agente de segurança na aba Segurança da sessão: começar um teste, ver ele rodando (item por item, o que pede
// antes de atacar) e o relatório, com a prova de cada achado e o pedido de correção.

const ITEM_STATE: Record<SecItemState, () => string> = {
  fila: () => t("na fila"),
  checando: () => t("testando"),
  esperando: () => t("esperando você"),
  sem_achado: () => t("sem achado"),
  achado: () => t("achado"),
  decidir: () => t("para você decidir"),
  pulado: () => t("pulado"),
};

const hhmm = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "");
const minutes = (a: string, b?: string) => Math.max(1, Math.round(((b ? new Date(b).getTime() : Date.now()) - new Date(a).getTime()) / 60_000));

/** A pergunta antes de atacar: o único lugar em âmbar. */
export function AskBox({ projectId, ask }: { projectId: string; ask: SecAsk }) {
  const answer = (ok: boolean) => void useSecAgent.getState().answer(projectId, ask.id, ok);
  return (
    <div className="sat-ask" role="alertdialog" aria-label={t("O agente de segurança precisa de você")}>
      <strong>
        <AlertTriangle size={13} aria-hidden /> {ask.title}
      </strong>
      <span>{ask.detail}</span>
      <div className="sat-row">
        <button className="primary" onClick={() => answer(true)}>
          {t("Pode rodar")}
        </button>
        <button className="quiet" onClick={() => answer(false)}>
          {t("Não, siga sem")}
        </button>
      </div>
    </div>
  );
}

function Sev({ f }: { f: Pick<SecTestFinding, "severity"> }) {
  return <span className={`sat-sev ${f.severity}`}>{t(SEVERITY_NAME[f.severity])}</span>;
}

function Items({ test }: { test: SecTest }) {
  return (
    <div className="sat-items">
      {test.items.map((i) => {
        const name = OWASP.find((o) => o.code === i.code)!.name;
        const has = test.findings.filter((f) => f.code === i.code).sort(bySecSeverity)[0];
        return (
          <div key={i.code} className={`sat-item ${i.state}`}>
            <span className="mono muted">{i.code}</span>
            <span className="sat-item-name">{t(name)}</span>
            <span className="sat-item-sum">
              {i.state === "checando" && <span className="sat-live" aria-hidden />}
              {(i.state === "achado" && has ? has.title : i.summary) || ITEM_STATE[i.state]()}
            </span>
            <span className="sat-item-end">{has ? <Sev f={has} /> : i.state === "sem_achado" ? <Check size={13} aria-label={t("sem achado")} /> : i.state === "esperando" ? <span className="sat-wait">{t("esperando você")}</span> : i.state === "decidir" ? <span className="muted">{t("decidir")}</span> : null}</span>
          </div>
        );
      })}
    </div>
  );
}

function Detail({ projectId, test, f, lead, ask, busy }: { projectId: string; test: SecTest; f: SecTestFinding; lead: string; ask(text: string): void; busy: boolean }) {
  const [rechecking, setRechecking] = useState(false);
  const recheck = async () => {
    setRechecking(true);
    await useSecAgent.getState().recheck(projectId, test.id, f.id);
    setRechecking(false);
  };
  const name = OWASP.find((o) => o.code === f.code)!.name;
  return (
    <div className="sat-detail">
      <div className="sat-row">
        <Sev f={f} />
        <span className="mono muted">
          {f.code} · {t(name)}
        </span>
        <span className="spacer" />
        <span className="muted sat-confirmed">
          <Check size={12} aria-hidden /> {f.confirmed === "duas_vezes" ? t("confirmado 2 vezes") : f.confirmed === "ferramenta" ? t("apontado pelo {tool}", { tool: f.tool ?? "" }) : t("visto no código")}
        </span>
      </div>
      <h3>{f.title}</h3>
      {f.explain && <p>{f.explain}</p>}
      {f.proof && (
        <div className="sat-ev">
          <span className="muted">{t("Prova")}</span>
          <pre className="mono">
            {f.proof.request}
            {"\n"}
            <span className="muted">{f.proof.response}</span>
          </pre>
        </div>
      )}
      {f.where && (
        <div className="sat-ev">
          <span className="muted">{t("Onde no código")}</span>
          <pre className="mono">{f.where}</pre>
        </div>
      )}
      {f.repeat && (
        <div className="sat-ev">
          <span className="muted">{t("Como repetir")}</span>
          <pre className="mono">{f.repeat}</pre>
        </div>
      )}
      {f.fix && (
        <div className="sat-ev">
          <span className="muted">{t("Como corrigir")}</span>
          <p>{f.fix}</p>
        </div>
      )}
      {f.recheck && (
        <p className={`sat-recheck${f.recheck.fixed ? " ok" : ""}`}>
          {f.recheck.fixed ? <Check size={13} aria-hidden /> : null} {f.recheck.detail} · {hhmm(f.recheck.at)}
        </p>
      )}
      <div className="sat-row">
        <button className="primary" disabled={busy} onClick={() => ask(fixFromTest(f))}>
          {t("Pedir correção ao {lead}", { lead })}
        </button>
        {f.replay && (
          <button disabled={rechecking} onClick={() => void recheck()}>
            <RotateCcw size={12} aria-hidden /> {rechecking ? t("Testando…") : t("Testar de novo")}
          </button>
        )}
      </div>
    </div>
  );
}

export function SecTestView({ project, url, lead, ask, busy }: { project: Project; url: string; lead: string; ask(text: string): void; busy: boolean }) {
  const tests = useSecAgent((s) => s.tests[project.id]);
  const error = useSecAgent((s) => s.error[project.id]);
  const tools = useSecAgent((s) => s.tools);
  const defaultMode = useSettings((s) => s.settings?.zap.projects[project.id]?.agentMode ?? "full");
  const conversationId = useChat((s) => s.current?.id ?? null);
  const [mode, setMode] = useState<SecMode>(defaultMode);
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => setMode(defaultMode), [defaultMode]);
  useEffect(() => {
    void useSecAgent.getState().load(project.id);
    if (!useSecAgent.getState().tools) void useSecAgent.getState().loadTools();
  }, [project.id]);
  const test = tests?.[0];
  const live = isLive(test);
  const ready = !!tools?.zap && !!tools.tools;
  const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(url);
  const start = () => void useSecAgent.getState().start(project.id, conversationId, url, mode);
  const exportReport = async () => {
    if (!test) return;
    try {
      const path = await bridge.secAgent.exportReport(project.id, test.id);
      if (path) useUi.getState().notify({ kind: "info", text: t("Relatório salvo em {path}", { path }) });
    } catch (err) {
      useUi.getState().notify({ kind: "error", text: errorText(err) });
    }
  };

  const starter = (
    <div className="sat-start">
      <Segmented<SecMode>
        value={mode}
        label={t("Teste do agente")}
        options={[
          ["light", t("Leve · só lê")],
          ["full", t("Completo · com ataques")],
        ]}
        onChange={setMode}
      />
      <button className="primary" disabled={!ready || !local || live} onClick={start}>
        {t("Testar agora")}
      </button>
      {!tools ? null : !ready ? (
        <button className="link-btn" onClick={() => useUi.getState().openSecurity("agent")}>
          {tools?.docker === "running" ? t("Preparar as ferramentas") : t("O agente precisa do Docker")}
        </button>
      ) : !local ? (
        <span className="muted">{t("Suba o app no Terminal ou escreva o endereço (só localhost).")}</span>
      ) : null}
    </div>
  );

  if (!test)
    return (
      <div className="sat">
        <div className="sat-intro">
          <Bug size={16} aria-hidden />
          <span>
            <strong>{t("Teste de segurança · OWASP Top 10")}</strong>
            <span className="muted">{t("O agente testa o app rodando como um invasor, com ferramentas de código aberto, e só reporta o que confirmou. O que ataca pede antes.")}</span>
          </span>
        </div>
        {starter}
        {error && <p className="field-error">{error}</p>}
        <button className="link-btn" onClick={() => useUi.getState().openSecurity("project", project.id)}>
          {t("Usuários de teste e “Nunca atacar” deste projeto")}
        </button>
      </div>
    );

  const done = test.items.filter((i) => isFinalItem(i.state)).length;
  const findings = [...test.findings].sort(bySecSeverity);
  const current = findings.find((f) => f.id === picked) ?? findings[0];
  const lastMsg = test.messages.slice(-2);

  return (
    <div className="sat">
      <header className="sat-head">
        <span className="sat-head-text">
          <strong>{live ? t("Teste de segurança · OWASP Top 10") : test.status === "done" ? t("Teste de segurança · terminou {time}", { time: hhmm(test.endedAt) }) : test.status === "cancelled" ? t("Teste de segurança · parado") : t("Teste de segurança · não terminou")}</strong>
          <span className="muted">
            {[test.mode === "light" ? t("Leve") : t("Completo"), test.url.replace(/^https?:\/\//, ""), live ? t("começou {time}", { time: hhmm(test.startedAt) }) : t("{n} min", { n: minutes(test.startedAt, test.endedAt) }), live ? t("{n} de 10 itens", { n: done }) : findings.length === 1 ? t("1 achado confirmado") : t("{n} achados confirmados", { n: findings.length })].join(" · ")}
          </span>
        </span>
        {live ? (
          <button onClick={() => void useSecAgent.getState().cancel(project.id)}>
            <Square size={11} aria-hidden /> {t("Parar")}
          </button>
        ) : (
          <>
            <button onClick={() => void exportReport()}>
              <FileText size={12} aria-hidden /> {t("Relatório em Markdown")}
            </button>
          </>
        )}
      </header>
      {test.why && !live && <p className="field-error">{test.why}</p>}
      {error && <p className="field-error">{error}</p>}
      {test.ask && <AskBox projectId={project.id} ask={test.ask} />}
      {lastMsg.length > 0 && (
        <div className="sat-msgs">
          {lastMsg.map((m, k) => (
            <p key={k}>
              <Bug size={12} aria-hidden /> {m.text}
            </p>
          ))}
        </div>
      )}
      {!live && findings.length > 0 && current && (
        <div className="sat-report">
          <div className="sat-list" role="listbox" aria-label={t("Achados")}>
            {findings.map((f) => (
              <button key={f.id} role="option" aria-selected={f.id === current.id} className={f.id === current.id ? "on" : undefined} onClick={() => setPicked(f.id)}>
                <span className="sat-row">
                  <Sev f={f} />
                  <span className="mono muted">{f.code}</span>
                  {f.recheck?.fixed && <Check size={12} aria-label={t("corrigido")} />}
                </span>
                <span>{f.title}</span>
              </button>
            ))}
          </div>
          <Detail projectId={project.id} test={test} f={current} lead={lead} ask={ask} busy={busy} />
        </div>
      )}
      {!live && findings.length === 0 && test.status === "done" && <p className="muted">{t("Nenhum achado confirmado. Veja abaixo o que foi testado em cada item.")}</p>}
      <Items test={test} />
      {test.log.length > 0 && (
        <details className="sat-log" open={live}>
          <summary className="muted">{t("O que cada ferramenta fez")}</summary>
          <ol className="mono">
            {test.log.slice(live ? -8 : -60).map((l, k) => (
              <li key={k} className={l.tone}>
                <span className="muted">{hhmm(l.at)}</span> <span>{l.who}</span> · {l.text}
              </li>
            ))}
          </ol>
        </details>
      )}
      {!live && starter}
    </div>
  );
}
