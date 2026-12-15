import { Check, ChevronRight, Circle, Code2, EyeOff, ExternalLink, Loader2, MonitorPlay, Settings2, ShieldCheck, Square, X } from "lucide-react";
import { useMemo, useState } from "react";
import type { Project } from "../../../shared/api";
import { bySeverity, fixRequest, sourceName, type SecurityFinding, type SecuritySeverity, type ZapPhaseId, type ZapProgressPhase } from "../../../shared/security";
import { bridge } from "../lib/bridge";
import { t } from "../lib/i18n";
import { useChat } from "../state/chat";
import { useConsole } from "../state/console";
import { useSecurity } from "../state/security";
import { useSettings } from "../state/settings";
import { errorText } from "../lib/errors";
import { useUi } from "../state/ui";
import { Segmented } from "./controls";
import { SecTestView } from "./SecAgentTest";

// Aba Segurança da sessão: o SonarQube olha o código, o ZAP olha o app rodando neste computador. Tudo vira uma lista
// só, da mais grave para a menos grave, e cada achado pode ir para o time corrigir.

const SEVERITY: Record<SecuritySeverity, () => string> = {
  high: () => t("Alta"),
  medium: () => t("Média"),
  low: () => t("Baixa"),
  info: () => t("Info"),
};

const PHASE: Record<ZapPhaseId, { title: () => string; hint: () => string }> = {
  login: { title: () => t("Entrar com a conta de teste"), hint: () => t("o ZAP preenche o login num navegador") },
  links: { title: () => t("Seguir os links"), hint: () => t("páginas que aparecem no HTML") },
  js: { title: () => t("Abrir no Firefox e clicar pelo app"), hint: () => t("páginas que só o JavaScript mostra") },
  api: { title: () => t("Testar as rotas da API"), hint: () => t("pela descrição OpenAPI") },
  passive: { title: () => t("Ler as respostas"), hint: () => t("cabeçalhos, cookies, dados vazando") },
  active: { title: () => t("Atacar"), hint: () => t("injeção, XSS e outros, com a sua confirmação") },
};

/** As etapas da conferência do ZAP e quanto cada uma viu (tela K). */
function ZapPhases({ phases }: { phases: ZapProgressPhase[] }) {
  const seen = phases.filter((p) => p.id === "links" || p.id === "js").reduce((n, p) => n + (p.count ?? 0), 0);
  const routes = phases.find((p) => p.id === "api")?.count;
  const js = phases.find((p) => p.id === "js")?.count;
  return (
    <div className="sec-phases">
      <div className="sec-phase-stats">
        <span>
          <strong>{seen}</strong> {t("páginas vistas")}
        </span>
        {js !== undefined && (
          <span>
            <strong>{js}</strong> {t("só com JavaScript")}
          </span>
        )}
        {routes !== undefined && (
          <span>
            <strong>{routes}</strong> {t("rotas da API")}
          </span>
        )}
      </div>
      <ol>
        {phases.map((p) => (
          <li key={p.id} className={`sec-phase ${p.state}`}>
            <span className="sec-phase-icon" aria-hidden>
              {p.state === "ok" ? <Check size={12} /> : p.state === "fail" ? <X size={12} /> : p.state === "run" ? <Loader2 size={12} className="spin" /> : <Circle size={8} />}
            </span>
            <span className="sec-phase-title">{PHASE[p.id].title()}</span>
            <span className="muted">
              {p.state === "fail" ? t("não deu certo: confira o login na tela Segurança") : p.count !== undefined ? (p.id === "api" ? t("{n} rotas", { n: p.count }) : t("{n} endereços", { n: p.count })) : PHASE[p.id].hint()}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

const time = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "");

function Finding({ f, onFix, onIgnore, disabled }: { f: SecurityFinding; onFix(): void; onIgnore?: () => void; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const more = !!(f.detail || f.fix);
  const meta = (
    <span className="muted">
      <code>{f.where}</code> · {sourceName(f)}
      {f.review && ` · ${t("a revisar")}`}
      {f.rule && ` · ${f.rule}`}
    </span>
  );
  return (
    <li className={`sec-finding sev-${f.severity}`}>
      <div className="sec-finding-row">
        <span className="sec-sev">
          <span className="sec-dot" aria-hidden />
          {SEVERITY[f.severity]()}
        </span>
        {more ? (
          <button className="sec-finding-main" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
            <strong>
              <ChevronRight size={12} aria-hidden className={open ? "open" : ""} />
              {f.title}
            </strong>
            {meta}
          </button>
        ) : (
          <div className="sec-finding-main">
            <strong>{f.title}</strong>
            {meta}
          </div>
        )}
        {onIgnore && (
          <button className="sec-ignore icon-btn" onClick={onIgnore} title={t("Não é problema aqui: some da lista deste projeto (dá para voltar na tela Segurança)")} aria-label={t("Ignorar neste projeto")}>
            <EyeOff size={13} aria-hidden />
          </button>
        )}
        <button className="sec-fix" onClick={onFix} disabled={disabled}>
          {t("Pedir correção")}
        </button>
      </div>
      {open && (
        <div className="sec-finding-more">
          {f.detail && <p>{f.detail}</p>}
          {f.fix && (
            <p>
              <span className="muted">{t("Como corrigir:")}</span> {f.fix}
            </p>
          )}
        </div>
      )}
    </li>
  );
}

export function SecurityPanel({ project, lead, ask, busy }: { project: Project; lead: string; ask(text: string): void; busy: boolean }) {
  const code = useSecurity((s) => s.code[project.id]);
  const app = useSecurity((s) => s.app[project.id]);
  const running = useSecurity((s) => s.busy[project.id]);
  const errors = useSecurity((s) => s.error[project.id]);
  const line = useSecurity((s) => s.line[project.id]);
  const phases = useSecurity((s) => s.phases[project.id]);
  const manual = useSecurity((s) => s.manual[project.id]);
  const conversationId = useChat((s) => s.current?.id ?? null);
  // O endereço do app do projeto (o terminal descobre quando o app sobe); dá para trocar à mão.
  const detected = useConsole((s) => Object.values(s.procs).filter((p) => p.projectId === project.id && p.kind === "app" && p.url).at(-1)?.url ?? "");
  const zapProject = useSettings((s) => s.settings?.zap.projects[project.id]);
  const fixed = zapProject?.urlMode === "fixed" ? zapProject.url : "";
  const [typed, setTyped] = useState<string | null>(null);
  const shownUrl = typed ?? (fixed || detected);
  const url = shownUrl.trim();
  const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(url);

  // Os alertas do ZAP marcados como "não é problema aqui" somem na hora (a próxima conferência já vem sem eles).
  const ignored = zapProject?.ignored;
  const findings = useMemo(() => {
    const off = new Set((ignored ?? []).map((i) => i.id));
    return [...(code?.findings ?? []), ...(app?.findings ?? []).filter((f) => !off.has(f.id)), ...(manual ?? [])].sort(bySeverity);
  }, [code, app, ignored, manual]);
  const ignore = (f: SecurityFinding) =>
    void bridge.settings
      .zapProject(project.id, { ignore: { id: f.id, title: f.title } })
      .then((settings) => useSettings.setState({ settings }))
      .catch((err) => useUi.getState().notify({ kind: "error", text: errorText(err) }));
  const high = findings.filter((f) => f.severity === "high");
  const sec = useSecurity.getState();

  const checkAll = async () => {
    await sec.scanCode(project.id, conversationId, true);
    if (local) await sec.scanApp(project.id, url, false);
  };
  const active = () => {
    if (!local) return;
    const ok = window.confirm(
      t("Varredura ativa em {url}?\n\nO ZAP vai mandar ataques de verdade (injeção, XSS…) para o app: pode criar, mudar ou apagar dados dele. Use só no app em desenvolvimento, com dados de teste. Leva vários minutos.", { url }),
    );
    if (ok) void sec.scanApp(project.id, url, true);
  };
  const [view, setView] = useState<"agent" | "checks">("agent");
  const sonarPath = code ? (() => {
    try {
      const u = new URL(code.url);
      return u.pathname + u.search;
    } catch {
      return "/";
    }
  })() : "/";

  return (
    <section className="sess-page sec" aria-label={t("Segurança")}>
      <header className="sess-page-head">
        <ShieldCheck size={15} aria-hidden />
        <strong>{t("Segurança")}</strong>
        <Segmented<"agent" | "checks">
          value={view}
          label={t("O que ver")}
          options={[
            ["agent", t("Agente de segurança")],
            ["checks", t("SonarQube e ZAP")],
          ]}
          onChange={setView}
        />
        <span className="spacer" />
        {view === "agent" ? null : running ? (
          <button onClick={() => void sec.cancel(project.id)}>
            <Square size={12} aria-hidden /> {t("Parar")}
          </button>
        ) : (
          <>
            <button onClick={active} disabled={!local} title={local ? t("Manda ataques de verdade ao app; pede confirmação") : t("Só para o app rodando neste computador (localhost)")}>
              {t("Varredura ativa…")}
            </button>
            <button className="primary" onClick={() => void checkAll()}>
              {t("Conferir de novo")}
            </button>
          </>
        )}
      </header>

      {view === "agent" ? (
        <SecTestView project={project} url={url} lead={lead} ask={ask} busy={busy} />
      ) : (
        <>
      <div className="sec-sources">
        <div className="sec-source">
          <div className="sec-source-head">
            <Code2 size={14} aria-hidden />
            <strong>{t("Código")}</strong>
            <span className="muted">· SonarQube</span>
            <span className="spacer" />
            {code && (
              <button className="link-btn" onClick={() => void bridge.sonarSetup.open(sonarPath)}>
                {t("Abrir")} <ExternalLink size={11} aria-hidden />
              </button>
            )}
          </div>
          <span className="sec-source-state">
            {running === "code"
              ? (line ?? t("analisando…"))
              : errors?.code
                ? errors.code
                : code
                  ? t("{n} achados · quality gate {gate} · {time}", { n: code.findings.length, gate: code.gate === "OK" ? t("aprovado") : code.gate === "ERROR" ? t("reprovado") : t("sem gate"), time: time(code.at) }) +
                    (code.auto ? ` · ${t("conferido sozinho depois da mudança")}` : "")
                  : t("Ainda não conferido.")}
          </span>
          {errors?.code && (
            <button className="link-btn" onClick={() => useUi.getState().openSecurity("sonar")}>
              {t("Configurar o SonarQube")}
            </button>
          )}
          {!running && !errors?.code && (
            <button className="link-btn" onClick={() => void sec.scanCode(project.id, conversationId, false)}>
              {t("Só buscar o que já foi analisado")}
            </button>
          )}
        </div>

        <div className="sec-source">
          <div className="sec-source-head">
            <MonitorPlay size={14} aria-hidden />
            <strong>{t("App rodando")}</strong>
            <span className="muted">· ZAP</span>
            <span className="spacer" />
            <button className="link-btn" onClick={() => useUi.getState().openSecurity("project", project.id)}>
              <Settings2 size={11} aria-hidden /> {t("Configurar")}
            </button>
          </div>
          <input className="mono sec-url" value={shownUrl} onChange={(e) => setTyped(e.target.value)} placeholder="http://localhost:5173" spellCheck={false} aria-label={t("Endereço do app")} />
          <span className="sec-source-state">
            {running === "app"
              ? (line ?? t("conferindo…"))
              : errors?.app
                ? errors.app
                : url && !local
                  ? t("Só endereços deste computador (localhost): varrer um site de outra pessoa sem autorização é ataque.")
                  : app
                    ? t("{n} achados · {mode} · {time}", { n: app.findings.length, mode: app.active ? t("varredura ativa") : app.depth === "complete" ? t("completa") : t("rápida"), time: time(app.at) }) +
                      (app.hidden ? ` · ${t("{n} fora da lista", { n: app.hidden })}` : "") +
                      (app.auto ? ` · ${t("conferido sozinho depois da mudança")}` : "")
                    : url
                      ? t("Sem ataques: só navega e observa as respostas. Roda no Docker.")
                      : t("Suba o app no Terminal ou escreva o endereço.")}
          </span>
          {running === "app" && phases && <ZapPhases phases={phases} />}
          {running !== "app" && app?.phases && app.phases.length > 0 && (
            <span className="field-hint">
              {app.phases
                .filter((p) => p.count !== undefined || p.state === "fail")
                .map((p) => (p.state === "fail" ? t("login não deu certo") : `${PHASE[p.id].title()}: ${p.count}`))
                .join(" · ")}
            </span>
          )}
        </div>
      </div>

      {findings.length > 0 && (
        <>
          <div className="sec-list-head">
            <span className="muted">{t("{n} achados, do mais grave para o menos", { n: findings.length })}</span>
            <span className="spacer" />
            {high.length > 0 && (
              <button className="primary" disabled={busy} onClick={() => ask(fixRequest(high))}>
                {high.length === 1 ? t("Corrigir o alto com o {lead}", { lead }) : t("Corrigir os {n} altos com o {lead}", { n: high.length, lead })}
              </button>
            )}
          </div>
          <ul className="sec-findings">
            {findings.map((f) => (
              <Finding key={f.id} f={f} disabled={busy} onFix={() => ask(fixRequest([f]))} onIgnore={f.source === "zap" ? () => ignore(f) : undefined} />
            ))}
          </ul>
        </>
      )}
      {findings.length === 0 && (code || app) && !running && <p className="muted">{t("Nada apontado nas últimas conferências.")}</p>}
      <p className="field-hint">{t("As conferências rodam neste computador. Os achados são de ferramentas automáticas: o time confere no código antes de mudar.")}</p>
        </>
      )}
    </section>
  );
}
