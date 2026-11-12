import { Check, ExternalLink, Loader2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { SonarDockerState } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { t } from "../lib/i18n";
import { useSettings } from "../state/settings";
import { useUi } from "../state/ui";

const errorText = (err: unknown) => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(err));

/** Texto traduzido com trechos em <b>negrito</b> e <c>código</c>. */
function rich(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /<(b|c)>(.*?)<\/\1>/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    out.push(text.slice(last, m.index));
    out.push(m[1] === "b" ? <strong key={m.index}>{m[2]}</strong> : <code key={m.index}>{m[2]}</code>);
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}

type ServerStatus = { state: "down" | "starting" | "up"; detail?: string; version?: string };

function Step({ n, title, done, active, children }: { n: number; title: string; done: boolean; active: boolean; children?: ReactNode }) {
  return (
    <li className={`sq-step${done ? " is-done" : ""}${active ? " is-active" : ""}`}>
      <span className="sq-num" aria-hidden>
        {done ? <Check size={13} /> : n}
      </span>
      <div className="sq-body">
        <strong>{title}</strong>
        {(active || done) && children}
      </div>
    </li>
  );
}

/** Passo a passo para ligar o SonarQube: Docker, servidor, primeiro acesso, token e teste. */
export function SonarSetupDialog() {
  const open = useUi((s) => s.sonarSetupOpen);
  const setOpen = useUi((s) => s.setSonarSetup);
  const sonar = useSettings((s) => s.settings?.sonar);
  const [docker, setDocker] = useState<SonarDockerState | null>(null);
  const [server, setServer] = useState<ServerStatus | null>(null);
  const [own, setOwn] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [login, setLogin] = useState("admin");
  const [password, setPassword] = useState("");
  const [paste, setPaste] = useState("");
  const [url, setUrl] = useState("");
  const [conn, setConn] = useState<{ ok: boolean; text: string } | null>(null);
  const alive = useRef(true);

  const dockerBusy = useRef(false);
  const refresh = useCallback(async () => {
    const status = bridge.sonarSetup.status().catch(() => ({ state: "down" as const }));
    if (!dockerBusy.current) {
      dockerBusy.current = true;
      void bridge.sonarSetup
        .docker()
        .catch(() => null)
        .then((d) => alive.current && setDocker(d))
        .finally(() => (dockerBusy.current = false));
    }
    const s = await status;
    if (alive.current) setServer(s);
  }, []);

  useEffect(() => {
    if (!open) return;
    alive.current = true;
    if (!useSettings.getState().settings) void useSettings.getState().load();
    setError(null);
    setConn(null);
    setLog([]);
    void refresh();
    const off = bridge.sonarSetup.onLog((line) => setLog((l) => [...l.slice(-5), line]));
    // Enquanto o assistente está aberto, acompanha o Docker e o servidor (ligar leva de segundos a alguns minutos).
    const timer = setInterval(() => void refresh(), 2000);
    return () => {
      alive.current = false;
      off();
      clearInterval(timer);
    };
  }, [open, refresh]);
  useEffect(() => setUrl(sonar?.url ?? ""), [sonar?.url]);

  if (!open) return null;

  const act = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await fn();
      await refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };
  const test = () =>
    act("test", async () => {
      const r = await useSettings.getState().testSonar();
      setConn(
        r.ok
          ? { ok: true, text: t("Conectado ao SonarQube {version} ({edition}).", { version: r.version, edition: r.edition === "community" ? "Community" : r.edition }) }
          : { ok: false, text: t("Ainda não conectou: {reason}.", { reason: r.reason }) },
      );
    });

  const local = !own && (sonar?.url ?? "").match(/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/);
  const up = server?.state === "up";
  // Com o servidor no ar, o Docker já está resolvido (mesmo antes de a consulta ao Docker voltar).
  const dockerOk = !!docker?.running || up;
  const hasToken = !!sonar?.hasToken;
  const connected = conn?.ok === true;
  const step = !own && !dockerOk ? 1 : !up ? 2 : !hasToken ? 3 : 4;

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="modal sq-modal" role="dialog" aria-modal="true" aria-label={t("Conectar o SonarQube")}>
        <header className="sq-head">
          <div>
            <h2>{t("Conectar o SonarQube")}</h2>
            <p className="muted">
              {t(
                "Opcional. Com ele, a verificação “SonarQube” mostra os problemas que as mudanças trouxeram e os agentes podem corrigir o que ele aponta. Sem ele, o Malha funciona igual: essas partes só ficam de fora.",
              )}
            </p>
          </div>
          <button className="icon-btn" onClick={() => setOpen(false)} aria-label={t("Fechar")}>
            <X size={16} />
          </button>
        </header>

        <div className="sq-choice" role="radiogroup" aria-label={t("Onde está o SonarQube")}>
          <button role="radio" aria-checked={!own} className={!own ? "on" : ""} onClick={() => setOwn(false)}>
            <strong>{t("Subir aqui, no Docker")}</strong>
            <span>{t("O Community, grátis, neste computador.")}</span>
          </button>
          <button role="radio" aria-checked={own} className={own ? "on" : ""} onClick={() => setOwn(true)}>
            <strong>{t("Já tenho um servidor")}</strong>
            <span>{t("Da empresa, ou que já roda em outro lugar.")}</span>
          </button>
        </div>

        <ol className="sq-steps">
          {own ? (
            <Step n={1} title={t("Endereço do servidor")} done={up} active>
              <div className="row">
                <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={t("https://sonar.empresa.com")} spellCheck={false} aria-label={t("Endereço do SonarQube")} />
                <button disabled={!!busy || !url.trim()} onClick={() => void act("url", () => useSettings.getState().update({ sonarUrl: url }))}>
                  {t("Salvar")}
                </button>
              </div>
              <p className="sq-state">
                {up
                  ? t("No ar (SonarQube {version}).", { version: server?.version ?? "" })
                  : server?.state === "starting"
                    ? t("Iniciando ({detail})…", { detail: server.detail ?? "" })
                    : t("Ainda sem resposta nesse endereço.")}
              </p>
            </Step>
          ) : (
            <>
              <Step n={1} title="Docker" done={dockerOk} active={step === 1}>
                {up ? (
                  <p className="sq-state">{t("Pronto.")}</p>
                ) : !docker ? (
                  <p className="sq-state">{t("Conferindo…")}</p>
                ) : !docker.installed ? (
                  <>
                    <p className="sq-state">{t("O Docker não está instalado. Ele é grátis para uso pessoal; instale, abra uma vez e volte aqui.")}</p>
                    <button onClick={() => void bridge.sonarSetup.openDocs("docker")}>
                      <ExternalLink size={14} aria-hidden /> {t("Baixar o Docker Desktop")}
                    </button>
                  </>
                ) : !docker.running ? (
                  <>
                    <p className="sq-state">{t("O Docker está instalado, mas desligado.")}</p>
                    {docker.canOpenDesktop && (
                      <button className="primary" disabled={!!busy} onClick={() => void act("docker", () => bridge.sonarSetup.openDocker())}>
                        {t("Abrir o Docker Desktop")}
                      </button>
                    )}
                    <p className="field-hint">{t("Ele leva até um minuto para ficar pronto; este passo se marca sozinho.")}</p>
                  </>
                ) : (
                  <p className="sq-state">{t("Pronto.")}</p>
                )}
              </Step>
              <Step n={2} title={t("Servidor SonarQube")} done={up} active={step === 2}>
                {up ? (
                  <p className="sq-state">{t("No ar em {url} (SonarQube {version}).", { url: sonar?.url ?? "", version: server?.version ?? "" })}</p>
                ) : server?.state === "starting" ? (
                  <p className="sq-state">
                    <Loader2 size={13} className="spin" aria-hidden /> {t("Iniciando ({detail})… na primeira vez leva uns 2 minutos.", { detail: server.detail ?? "" })}
                  </p>
                ) : (
                  <>
                    <p className="sq-state">
                      {docker?.container
                        ? t("O container {name} existe, mas está parado.", { name: docker.container.name })
                        : docker?.image
                          ? t("Vai criar o container malha-sonarqube na porta 9000.")
                          : t("Vai baixar a imagem do SonarQube Community (cerca de 1 GB, só na primeira vez) e criar o container malha-sonarqube na porta 9000.")}
                    </p>
                    {!local && (
                      <p className="field-hint">
                        {t("O endereço configurado não é deste computador ({url}). Para usar o do Docker, ele volta a ser http://localhost:9000.", { url: sonar?.url ?? "" })}
                      </p>
                    )}
                    <button
                      className="primary"
                      disabled={!!busy || !dockerOk}
                      onClick={() =>
                        void act("start", async () => {
                          if (!local) await useSettings.getState().update({ sonarUrl: "http://localhost:9000" });
                          await bridge.sonarSetup.start();
                        })
                      }
                    >
                      {busy === "start" ? <Loader2 size={14} className="spin" aria-hidden /> : null} {docker?.container ? t("Ligar o SonarQube") : t("Subir o SonarQube")}
                    </button>
                    {log.length > 0 && <pre className="sq-log">{log.join("\n")}</pre>}
                  </>
                )}
              </Step>
            </>
          )}

          <Step n={own ? 2 : 3} title={t("Primeiro acesso e token")} done={hasToken} active={up && !hasToken}>
            <p className="field-hint">
              {rich(
                t(
                  "Na primeira vez, abra o SonarQube, entre com <c>admin</c> / <c>admin</c> e troque a senha (ele pede). Depois gere o token aqui com o seu login: a senha vai só para o seu servidor e não fica guardada.",
                ),
              )}
            </p>
            <button onClick={() => void bridge.sonarSetup.open("/")}>
              <ExternalLink size={14} aria-hidden /> {t("Abrir o SonarQube")}
            </button>
            <div className="sq-token">
              <input value={login} onChange={(e) => setLogin(e.target.value)} placeholder={t("login")} autoComplete="off" spellCheck={false} aria-label={t("Login do SonarQube")} />
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t("senha")} autoComplete="off" aria-label={t("Senha do SonarQube")} />
              <button
                className="primary"
                disabled={!!busy || !login.trim() || !password}
                onClick={() =>
                  void act("token", async () => {
                    await bridge.sonarSetup.generateToken(login.trim(), password);
                    await useSettings.getState().load();
                    setPassword("");
                    await test();
                  })
                }
              >
                {t("Gerar o token")}
              </button>
            </div>
            <details className="sq-alt">
              <summary>{t("Prefiro colar um token que já tenho")}</summary>
              <p className="field-hint">
                {t("No SonarQube: My Account → Security → Generate Tokens (tipo “User”).")}{" "}
                <button type="button" className="link-btn" onClick={() => void bridge.sonarSetup.open("/account/security")}>
                  {t("Abrir essa página")}
                </button>
              </p>
              <div className="row">
                <input type="password" value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="squ_…" autoComplete="off" spellCheck={false} aria-label={t("Token do SonarQube")} />
                <button
                  disabled={!!busy || !paste.trim()}
                  onClick={() =>
                    void act("paste", async () => {
                      await useSettings.getState().setSonarToken(paste);
                      setPaste("");
                      await test();
                    })
                  }
                >
                  {t("Salvar")}
                </button>
              </div>
            </details>
            {hasToken && <p className="sq-state">{t("Token guardado, cifrado neste computador ({hint}).", { hint: sonar?.tokenHint ?? "" })}</p>}
          </Step>

          <Step n={own ? 3 : 4} title={t("Testar e usar")} done={connected} active={up && hasToken}>
            <button className={connected ? "" : "primary"} disabled={!!busy} onClick={() => void test()}>
              {busy === "test" ? <Loader2 size={14} className="spin" aria-hidden /> : null} {t("Testar a conexão")}
            </button>
            {conn && <p className={conn.ok ? "sq-state is-ok" : "field-error"}>{conn.text}</p>}
            {connected && (
              <ul className="sq-next">
                <li>{rich(t("Num bloco <b>Verificação</b>, marque <b>SonarQube</b>: ele analisa o projeto antes e depois das mudanças."))}</li>
                <li>
                  {rich(
                    t("Num <b>agente</b>, escolha <b>Usar o SonarQube</b>: ele recebe o que o SonarQube aponta, corrige o que for da tarefa e sugere o resto."),
                  )}
                </li>
                <li>{rich(t("Ou comece pelo modelo pronto <b>Corrigir o que o SonarQube aponta</b>."))}</li>
              </ul>
            )}
          </Step>
        </ol>
        {error && <p className="field-error">{error}</p>}
        <div className="modal-actions">
          {connected && (
            <button
              onClick={() => {
                setOpen(false);
                useUi.getState().setTemplates(true);
              }}
            >
              {t("Ver o modelo pronto")}
            </button>
          )}
          <button className="primary" onClick={() => setOpen(false)}>
            {connected ? t("Pronto") : t("Fechar")}
          </button>
        </div>
      </div>
    </div>
  );
}

const SONAR_MODES: Array<{ value: "" | "issues" | "analyze"; label: string }> = [
  { value: "", label: t("Não usar") },
  { value: "issues", label: t("Ler o que o SonarQube aponta") },
  { value: "analyze", label: t("Analisar antes e ler o que ele aponta") },
];

/** Campo "Usar o SonarQube" do agente, com o estado da conexão e o atalho para o assistente. */
export function SonarAgentField({ value, onChange, disabled }: { value: "issues" | "analyze" | undefined; onChange(v: "issues" | "analyze" | undefined): void; disabled?: boolean }) {
  const sonar = useSettings((s) => s.settings?.sonar);
  useEffect(() => {
    if (!useSettings.getState().settings) void useSettings.getState().load();
  }, []);
  return (
    <div className="field">
      <span className="field-label">{t("Usar o SonarQube")}</span>
      <select value={value ?? ""} disabled={disabled} onChange={(e) => onChange((e.target.value || undefined) as "issues" | "analyze" | undefined)} aria-label={t("Usar o SonarQube")}>
        {SONAR_MODES.map((m) => (
          <option key={m.value} value={m.value}>
            {m.label}
          </option>
        ))}
      </select>
      <span className="field-hint">
        {value === "analyze"
          ? t("Analisa o projeto (leva alguns minutos) e o agente recebe os problemas em aberto, do mais grave para o menos: corrige o que for da tarefa e sugere o resto.")
          : value === "issues"
            ? t("O agente recebe os problemas em aberto da última análise no servidor: corrige o que for da tarefa e sugere o resto.")
            : t("Opcional: o agente pode receber os problemas que o SonarQube aponta no projeto.")}{" "}
        {value && !sonar?.hasToken && t("O SonarQube ainda não está conectado: enquanto isso, o agente segue sem ele. ")}
        <button type="button" className="link-btn" onClick={() => useUi.getState().setSonarSetup(true)}>
          {sonar?.hasToken ? t("Configuração do SonarQube") : t("Conectar o SonarQube")}
        </button>
      </span>
    </div>
  );
}
