import { ExternalLink, KeyRound, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { bridge } from "../lib/bridge";
import { t } from "../lib/i18n";
import { needsLogin, useClaudeAuth } from "../state/claudeAuth";

// Entrar de novo no Claude Code sem abrir o terminal: o Malha roda `claude auth login`, o navegador abre na página
// da Anthropic e, depois de autorizar, você cola aqui o código que a página mostra. A senha fica só com a Anthropic.

const errorText = (err: unknown) => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(err));

/** O aviso no alto da janela quando o login expirou. */
export function ClaudeLoginBanner() {
  const state = useClaudeAuth((s) => s.state);
  const dismissed = useClaudeAuth((s) => s.dismissed);
  if (!needsLogin(state) || dismissed) return null;
  return (
    <div className="login-banner" role="alert">
      <KeyRound size={15} aria-hidden />
      <span>{t("O login do Claude Code expirou. As etapas do Claude não rodam até você entrar de novo.")}</span>
      <button className="primary" onClick={() => useClaudeAuth.getState().openDialog(true)}>
        {t("Entrar de novo")}
      </button>
      <button className="icon-btn" onClick={() => useClaudeAuth.getState().dismiss()} aria-label={t("Fechar aviso")}>
        <X size={15} />
      </button>
    </div>
  );
}

/** O botão que aparece junto de uma etapa ou mensagem que falhou pelo login. */
export function ClaudeLoginButton({ className = "primary" }: { className?: string }) {
  useEffect(() => useClaudeAuth.getState().loginFailed(), []);
  return (
    <button className={className} onClick={() => useClaudeAuth.getState().openDialog(true)} title={t("O login do Claude Code expirou: entre de novo pelo navegador")}>
      <KeyRound size={13} aria-hidden /> {t("Entrar no Claude de novo")}
    </button>
  );
}

type Phase = "idle" | "opening" | "waiting" | "sending" | "done";

export function ClaudeLoginDialog() {
  const open = useClaudeAuth((s) => s.dialogOpen);
  const [phase, setPhase] = useState<Phase>("idle");
  const [url, setUrl] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);

  useEffect(() => {
    if (!open) return;
    setPhase("idle");
    setUrl(null);
    setCode("");
    setError(null);
    return bridge.claudeAuth.onUrl((u) => {
      setUrl(u);
      setPhase((p) => (p === "opening" ? "waiting" : p));
    });
  }, [open]);

  if (!open) return null;

  const start = async () => {
    setError(null);
    setPhase("opening");
    running.current = true;
    try {
      await bridge.claudeAuth.login();
      const s = await useClaudeAuth.getState().check(true);
      if (s && !s.loggedIn) throw new Error(t("O login terminou, mas o Claude Code ainda diz que não entrou. Tente de novo."));
      setPhase("done");
    } catch (err) {
      if (running.current) {
        setError(errorText(err));
        setPhase("idle");
      }
    } finally {
      running.current = false;
    }
  };
  const send = async () => {
    setError(null);
    try {
      setPhase("sending");
      await bridge.claudeAuth.sendCode(code);
    } catch (err) {
      setError(errorText(err));
      setPhase("waiting");
    }
  };
  const close = () => {
    if (running.current) {
      running.current = false;
      void bridge.claudeAuth.cancel();
    }
    useClaudeAuth.getState().openDialog(false);
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal sq-modal" role="dialog" aria-modal="true" aria-label={t("Entrar no Claude Code")}>
        <header className="sq-head">
          <div>
            <h2>{t("Entrar no Claude Code")}</h2>
            <p className="muted">{t("É o login que as etapas do Claude usam na sua assinatura. Você entra pelo navegador, na página da Anthropic; o Malha não vê a sua senha.")}</p>
          </div>
          <button className="icon-btn" onClick={close} aria-label={t("Fechar")}>
            <X size={16} />
          </button>
        </header>

        {phase === "done" ? (
          <p className="sq-state">{t("Pronto: você entrou de novo. As etapas do Claude já podem rodar.")}</p>
        ) : phase === "idle" || phase === "opening" ? (
          <>
            <p className="sq-state">{t("1. O navegador abre na página da Anthropic: entre e autorize.")}</p>
            <p className="sq-state">{t("2. A página mostra um código: copie e cole aqui.")}</p>
            <div className="row">
              <button className="primary" disabled={phase === "opening"} onClick={() => void start()}>
                {phase === "opening" ? t("Abrindo o navegador…") : t("Abrir o navegador")}
              </button>
            </div>
          </>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (code.trim()) void send();
            }}
          >
            <p className="sq-state">{t("Depois de autorizar, a página mostra um código. Cole aqui:")}</p>
            <div className="row">
              <input
                className="mono"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder={t("Cole o código da página")}
                aria-label={t("Código da página de login")}
                spellCheck={false}
                autoFocus
                disabled={phase === "sending"}
              />
              <button className="primary" type="submit" disabled={!code.trim() || phase === "sending"}>
                {phase === "sending" ? t("Entrando…") : t("Entrar")}
              </button>
            </div>
            {url && (
              <button type="button" className="link-btn" onClick={() => void bridge.claudeAuth.openLink()}>
                <ExternalLink size={12} aria-hidden /> {t("O navegador não abriu? Abrir a página de novo")}
              </button>
            )}
          </form>
        )}

        {error && <p className="field-error">{error}</p>}

        <details className="sq-alt">
          <summary>{t("Prefere o terminal?")}</summary>
          <code className="mono settings-cmd">claude auth login</code>
          <button onClick={() => void useClaudeAuth.getState().check(true).then((s) => s?.loggedIn && setPhase("done"))}>{t("Já entrei")}</button>
        </details>

        <div className="modal-actions">
          <button className={phase === "done" ? "primary" : ""} onClick={close}>
            {phase === "done" ? t("Concluir") : t("Fechar")}
          </button>
        </div>
      </div>
    </div>
  );
}
