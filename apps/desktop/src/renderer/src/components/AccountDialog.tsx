import { useEffect, useState, type FormEvent } from "react";
import type { AccountStatus } from "../../../shared/api";
import { intlLocale, t } from "../lib/i18n";
import { useAccount } from "../state/account";
import { useUi } from "../state/ui";

const when = (iso: string) => new Date(iso).toLocaleString(intlLocale(), { dateStyle: "short", timeStyle: "short" });

const LICENSE_TEXT: Record<AccountStatus["license"], string> = {
  none: t("ainda não baixada"),
  valid: t("válida"),
  expired: t("vencida — valem os limites do plano gratuito até renovar (conecte-se à internet)"),
  invalid: t("não confere com a assinatura do servidor — valem os limites do plano gratuito"),
};

export function AccountDialog() {
  const open = useUi((s) => s.accountOpen);
  const setOpen = useUi((s) => s.setAccount);
  const status = useAccount((s) => s.status);
  const { load, login, signup, logout, refresh } = useAccount.getState();

  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    if (open) {
      void load();
      setPassword("");
      setMessage(null);
    }
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  if (!open) return null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    const res = await (mode === "login" ? login : signup)(email.trim(), password);
    setBusy(false);
    setPassword(""); // a senha não fica na tela nem no estado depois de enviada
    if (res.ok) setMessage({ kind: "ok", text: mode === "login" ? t("Você entrou.") : t("Conta criada. Você já está dentro.") });
    else setMessage({ kind: "error", text: res.message });
  };

  const renew = async () => {
    setBusy(true);
    const res = await refresh();
    setBusy(false);
    setMessage(res.ok ? { kind: "ok", text: t("Licença atualizada.") } : { kind: "error", text: res.message });
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={t("Conta")}>
        <h2>{t("Conta")}</h2>

        {!status ? (
          <p className="muted">{t("Carregando…")}</p>
        ) : !status.configured ? (
          <p className="muted">{t("Este app não está ligado a um servidor Malha: tudo funciona localmente, sem conta e sem limites de plano.")}</p>
        ) : status.signedIn ? (
          <>
            <div className="account-summary">
              <div>
                <strong>{status.email}</strong>
              </div>
              <div>
                {t("Plano")} <span className="chip chip-completed">{status.plan?.name}</span>
              </div>
              <div className="muted">
                {t("Licença: {state}", { state: LICENSE_TEXT[status.license] })}
                {status.license === "valid" && status.licenseExpiresAt && t(" (renova sozinha; vale até {when} se ficar offline)", { when: when(status.licenseExpiresAt) })}
              </div>
              <div className="muted">{t("Servidor: {server}", { server: status.server ?? "" })}</div>
            </div>
            {status.limits && (
              <ul className="limits">
                <li>{t("Pipelines na nuvem: até {n}", { n: status.limits.maxCloudGraphs })}</li>
                <li>{t("Ramos em paralelo por fork: até {n}", { n: status.limits.maxParallelBranches })}</li>
                <li>{t("Nós por pipeline (ao executar): até {n}", { n: status.limits.maxNodesPerGraph })}</li>
              </ul>
            )}
            {message && <p className={message.kind === "error" ? "field-error" : "field-hint"}>{message.text}</p>}
            <div className="modal-actions">
              <button disabled={busy} onClick={() => void renew()} title={t("Baixa a licença de novo (use depois de mudar de plano)")}>
                {t("Atualizar licença")}
              </button>
              <button className="danger" disabled={busy} onClick={() => void logout()}>
                {t("Sair da conta")}
              </button>
              <button onClick={() => setOpen(false)}>{t("Fechar")}</button>
            </div>
          </>
        ) : (
          <form className="form" onSubmit={(e) => void submit(e)}>
            <p className="muted">
              {t("A conta guarda seus pipelines na nuvem e define o seu plano. Os agentes continuam usando a")} <strong>{t("sua")}</strong>{" "}
              {t("API key da Anthropic, que nunca sai deste computador.")}
            </p>
            <label className="field">
              <span className="field-label">{t("E-mail")}</span>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" autoFocus required />
            </label>
            <label className="field">
              <span className="field-label">{t("Senha")}</span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                minLength={mode === "signup" ? 10 : undefined}
                required
              />
              {mode === "signup" && <span className="field-hint">{t("Mínimo de 10 caracteres.")}</span>}
            </label>
            {message && (
              <p className={message.kind === "error" ? "field-error" : "field-hint"} role={message.kind === "error" ? "alert" : "status"}>
                {message.text}
              </p>
            )}
            <div className="modal-actions">
              <button type="button" onClick={() => (setMode(mode === "login" ? "signup" : "login"), setMessage(null))}>
                {mode === "login" ? t("Criar uma conta") : t("Já tenho conta")}
              </button>
              <button type="button" onClick={() => setOpen(false)}>
                {t("Fechar")}
              </button>
              <button type="submit" className="primary" disabled={busy || !email.trim() || !password}>
                {mode === "login" ? t("Entrar") : t("Criar conta")}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
