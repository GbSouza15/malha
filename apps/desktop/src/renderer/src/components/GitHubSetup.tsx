import { Check, Copy, ExternalLink, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { GitHubState } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { t } from "../lib/i18n";
import { useUi } from "../state/ui";

// Passo a passo do GitHub: instalar o GitHub CLI (pelo winget ou pelo site), entrar na conta pelo navegador com o
// código de uso único e pronto: a Revisão passa a abrir pull requests. O login fica com o próprio GitHub CLI.

const errorText = (err: unknown) => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(err));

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

export function GitHubSetupDialog() {
  const open = useUi((s) => s.githubSetupOpen);
  const setOpen = useUi((s) => s.setGithubSetup);
  const [state, setState] = useState<GitHubState | null>(null);
  const [busy, setBusy] = useState<"install" | "login" | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const alive = useRef(true);

  const refresh = useCallback(async () => {
    const s = await bridge.githubSetup.state().catch(() => null);
    if (alive.current && s) setState(s);
  }, []);

  useEffect(() => {
    if (!open) return;
    alive.current = true;
    setError(null);
    setLog([]);
    setCode(null);
    void refresh();
    const offLog = bridge.githubSetup.onLog((line) => setLog((l) => [...l.slice(-5), line]));
    const offCode = bridge.githubSetup.onCode((c) => setCode(c));
    const timer = setInterval(() => void refresh(), 3000);
    return () => {
      alive.current = false;
      offLog();
      offCode();
      clearInterval(timer);
    };
  }, [open, refresh]);

  if (!open) return null;

  const act = async (what: "install" | "login", fn: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
      setCode(null);
      await refresh();
    }
  };
  const close = () => {
    if (busy === "login") void bridge.githubSetup.cancelLogin();
    setOpen(false);
  };

  const installed = !!state?.installed;
  const logged = !!state?.loggedIn;
  const step = !installed ? 1 : !logged ? 2 : 3;

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal sq-modal" role="dialog" aria-modal="true" aria-label={t("Conectar o GitHub")}>
        <header className="sq-head">
          <div>
            <h2>{t("Conectar o GitHub")}</h2>
            <p className="muted">
              {t("Opcional. Com ele, a Revisão envia a branch e abre o pull request no GitHub para você. Sem ele, todo o resto funciona igual.")}
            </p>
          </div>
          <button className="icon-btn" onClick={close} aria-label={t("Fechar")}>
            <X size={16} />
          </button>
        </header>

        <ol className="sq-steps">
          <Step n={1} title={t("Instalar o GitHub CLI")} done={installed} active={step === 1}>
            {!state ? (
              <p className="sq-state">{t("Conferindo…")}</p>
            ) : installed ? (
              <p className="sq-state">{t("Instalado (versão {v}).", { v: state.version ?? "?" })}</p>
            ) : (
              <>
                <p className="sq-state">
                  {t("O GitHub CLI é o programa oficial do GitHub para o terminal. É grátis e o Malha usa ele para falar com o GitHub, sem guardar senha nem token.")}
                </p>
                <div className="row">
                  {state.winget && (
                    <button className="primary" disabled={busy !== null} onClick={() => void act("install", () => bridge.githubSetup.install())}>
                      {busy === "install" ? t("Instalando…") : t("Instalar agora")}
                    </button>
                  )}
                  <button disabled={busy !== null} onClick={() => void bridge.githubSetup.open("install")}>
                    <ExternalLink size={13} aria-hidden /> {t("Baixar do site")}
                  </button>
                  <button disabled={busy !== null} onClick={() => void refresh()}>
                    {t("Já instalei")}
                  </button>
                </div>
                {state.winget && (
                  <p className="field-hint">
                    {t("“Instalar agora” usa o winget, o instalador de programas do Windows. O Windows pode pedir permissão de administrador; aceite na janela que aparecer.")}
                  </p>
                )}
                {busy === "install" && log.length > 0 && <pre className="sq-log">{log.join("\n")}</pre>}
                <details className="sq-alt">
                  <summary>{t("Prefere o terminal?")}</summary>
                  <code className="mono settings-cmd">winget install --id GitHub.cli</code>
                  <span className="field-hint">{t("No Mac: brew install gh. No Linux: veja as instruções em cli.github.com.")}</span>
                </details>
              </>
            )}
          </Step>

          <Step n={2} title={t("Entrar na sua conta do GitHub")} done={logged} active={step === 2}>
            {logged ? (
              <p className="sq-state">{state?.account ? t("Conectado como @{account}.", { account: state.account }) : t("Conectado.")}</p>
            ) : code ? (
              <>
                <p className="sq-state">{t("O navegador abriu na página do GitHub. Cole este código lá e autorize:")}</p>
                <div className="gh-code">
                  <code>{code}</code>
                  <button
                    onClick={() => {
                      void navigator.clipboard.writeText(code);
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1500);
                    }}
                  >
                    <Copy size={13} aria-hidden /> {copied ? t("Copiado") : t("Copiar")}
                  </button>
                  <button onClick={() => void bridge.githubSetup.open("device")}>
                    <ExternalLink size={13} aria-hidden /> {t("Abrir a página de novo")}
                  </button>
                </div>
                <p className="field-hint">{t("Esperando você autorizar no navegador… Esta tela atualiza sozinha.")}</p>
                <button onClick={() => void bridge.githubSetup.cancelLogin()}>{t("Cancelar")}</button>
              </>
            ) : (
              <>
                <p className="sq-state">
                  {t("Você entra pelo navegador, com a sua senha do GitHub e, se tiver, a verificação em duas etapas. O Malha não vê nada disso.")}
                </p>
                <button className="primary" disabled={busy !== null} onClick={() => void act("login", () => bridge.githubSetup.login())}>
                  {busy === "login" ? t("Abrindo o navegador…") : t("Entrar no GitHub")}
                </button>
                <details className="sq-alt">
                  <summary>{t("Prefere o terminal?")}</summary>
                  <code className="mono settings-cmd">gh auth login</code>
                  <span className="field-hint">{t("Escolha GitHub.com, HTTPS e “Login with a web browser”. Depois clique em “Já entrei” aqui.")}</span>
                  <button onClick={() => void refresh()}>{t("Já entrei")}</button>
                </details>
              </>
            )}
          </Step>

          <Step n={3} title={t("Pronto para abrir pull requests")} done={logged} active={step === 3}>
            <p className="sq-state">
              {t("Na Revisão, o botão “Pull request” envia a branch para o remoto origin do repositório e abre o PR com a descrição que o Malha monta. O repositório precisa estar no GitHub.")}
            </p>
          </Step>
        </ol>

        {error && <p className="field-error">{error}</p>}

        <div className="modal-actions">
          <button className={logged ? "primary" : ""} onClick={close}>
            {logged ? t("Concluir") : t("Fechar")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** A seção do GitHub nas Configurações: diz se está conectado e abre o passo a passo. */
export function GitHubSection() {
  const [state, setState] = useState<GitHubState | null>(null);
  const wizard = useUi((s) => s.githubSetupOpen);
  useEffect(() => {
    if (!wizard) void bridge.githubSetup.state().then(setState).catch(() => setState(null));
  }, [wizard]);
  const ready = !!state?.installed && state.loggedIn;
  return (
    <div className="field">
      <span className="field-label">{t("GitHub (opcional)")}</span>
      <span className="field-hint">
        {ready
          ? state?.account
            ? t("Conectado como @{account}: a Revisão abre pull requests.", { account: state.account })
            : t("Conectado: a Revisão abre pull requests.")
          : t("Para a Revisão abrir pull requests no GitHub. O assistente instala o GitHub CLI e entra na sua conta pelo navegador.")}
      </span>
      <button
        className={ready ? "" : "primary"}
        onClick={() => {
          useUi.getState().setSettings(false);
          useUi.getState().setGithubSetup(true);
        }}
      >
        {ready ? t("Abrir o assistente do GitHub") : t("Conectar o GitHub (passo a passo)")}
      </button>
    </div>
  );
}
