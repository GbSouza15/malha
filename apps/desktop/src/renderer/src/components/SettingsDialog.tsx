import { useEffect, useState } from "react";
import { COSMOS_CREDITS } from "../lib/cosmos";
import { LOCALES, locale, setLocale, t, type Locale } from "../lib/i18n";
import { useModels } from "../state/models";
import { useSettings } from "../state/settings";
import { ModelSelect } from "./ModelSelect";
import { ProviderSection } from "./ProviderSection";
import { GitHubSection } from "./GitHubSetup";
import { useUi } from "../state/ui";
import { errorText } from "../lib/errors";
import type { Provider } from "../../../shared/api";


export function SettingsDialog() {
  const open = useUi((s) => s.settingsOpen);
  const setOpen = useUi((s) => s.setSettings);
  const settings = useSettings((s) => s.settings);
  const { load, update, setApiKey, clearApiKey, test } = useSettings.getState();

  const [keyDraft, setKeyDraft] = useState("");
  const [model, setModel] = useState("");
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // A fonte marcada na tela: "outro provedor" pode estar marcado antes de existir um salvo.
  const [choice, setChoice] = useState<Provider | null>(null);
  useEffect(() => setChoice(settings?.provider ?? null), [settings?.provider]);

  useEffect(() => {
    if (open) {
      void load();
      setKeyDraft("");
      setStatus(null);
    }
  }, [open, load]);
  useEffect(() => setModel(settings?.model ?? ""), [settings?.model]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  if (!open) return null;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      setStatus({ kind: "error", text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const saveKey = () =>
    run(async () => {
      await setApiKey(keyDraft);
      void useModels.getState().load(true); // a lista passa a ser a da conta desta chave
      setKeyDraft(""); // a chave digitada não fica na tela depois de guardada
      setStatus({ kind: "ok", text: t("Chave guardada, cifrada neste computador.") });
    });

  const testKey = () =>
    run(async () => {
      setStatus({ kind: "ok", text: t("Conferindo com a Anthropic…") });
      const res = await test(keyDraft.trim() || undefined);
      setStatus(res.ok ? { kind: "ok", text: t("A Anthropic aceitou a chave.") } : { kind: "error", text: t("Chave não confirmada: {reason}.", { reason: res.reason }) });
    });

  const usingApi = (choice ?? settings?.provider ?? "api") === "api";
  const usingCompat = choice === "compat";
  const pick = (p: Provider) => {
    setChoice(p);
    setStatus(null);
    // Outro provedor só passa a valer depois de escolhido e salvo na seção dele.
    if (p === "compat" && !settings?.compat) return;
    void run(async () => (await update({ provider: p }), await useModels.getState().load(true)));
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="modal modal-wide" role="dialog" aria-modal="true" aria-label={t("Configurações")}>
        <h2>{t("Configurações")}</h2>

        <label className="field">
          <span className="field-label">Idioma · Language</span>
          <select value={locale()} onChange={(e) => setLocale(e.target.value as Locale)}>
            {LOCALES.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
          <span className="field-hint">{t("A janela recarrega para trocar o idioma.")}</span>
        </label>

        {!settings ? (
          <p className="muted">{t("Carregando…")}</p>
        ) : (
          <>
            <div className="field">
              <span className="field-label">{t("Aparência")}</span>
              <div className="segmented" role="radiogroup" aria-label={t("Aparência")}>
                {(
                  [
                    ["default", t("Padrão")],
                    ["ascii", t("Terminal (ASCII)")],
                  ] as const
                ).map(([look, label]) => (
                  <button key={look} type="button" role="radio" aria-checked={settings.look === look} className={settings.look === look ? "on" : undefined} onClick={() => void run(() => update({ look }))}>
                    {label}
                  </button>
                ))}
              </div>
              <span className="field-hint">{t("Terminal: o mesmo app com linhas finas, selos [ ok ], barras em blocos e spinner de terminal, inclusive no entalhe.")}</span>
            </div>

            <label className="check">
              <input type="checkbox" checked={settings.notch} onChange={(e) => void run(() => update({ notch: e.target.checked }))} />
              <span>
                <strong>{t("Entalhe no alto da tela")}</strong>
                <span className="field-hint">
                  {t("Uma pílula no topo, com o personagem do Malha: passando o mouse, mostra a música, as execuções, as aprovações, os limites e atalhos. Com ele, fechar a janela deixa o Malha na bandeja, perto do relógio.")}
                </span>
              </span>
            </label>

            <fieldset className="radios">
              <legend className="field-label">{t("Fonte de IA")}</legend>
              <label className="check">
                <input type="radio" name="provider" checked={usingApi} onChange={() => pick("api")} />
                <span>
                  <strong>{t("Minha API key da Anthropic")}</strong>
                  <span className="field-hint">
                    {t("O uso é cobrado direto na sua conta da Anthropic. A chave fica cifrada neste computador e nunca é enviada à Malha.")}
                  </span>
                </span>
              </label>
              {settings.availableProviders.includes("claude-code") && (
                <label className="check">
                  <input type="radio" name="provider" checked={choice === "claude-code"} onChange={() => pick("claude-code")} />
                  <span>
                    <strong>{t("Claude Code instalado neste computador (uso pessoal)")}</strong>
                    <span className="field-hint">
                      {t("Usa o seu login do")} <code>claude</code>
                      {t(". Serve para desenvolver e testar; não deve ser oferecido a clientes.")}
                    </span>
                  </span>
                </label>
              )}
              <label className="check">
                <input type="radio" name="provider" checked={usingCompat} onChange={() => pick("compat")} />
                <span>
                  <strong>{t("Outro provedor: OpenRouter, DeepSeek, Kimi, GLM, Ollama…")}</strong>
                  <span className="field-hint">{t("O mesmo time e as mesmas ferramentas com outros modelos, inclusive modelos abertos rodando no seu computador.")}</span>
                </span>
              </label>
            </fieldset>

            {usingCompat && <ProviderSection active={settings.provider === "compat"} />}

            {usingApi && (
              <div className="field">
                <span className="field-label">API key</span>
                <p className="note" aria-live="polite">
                  {settings.hasApiKey ? (
                    <>
                      {t("Chave guardada:")} <code>{settings.apiKeyHint}</code>
                    </>
                  ) : (
                    t("Nenhuma chave guardada. Crie uma no console da Anthropic e cole abaixo.")
                  )}
                </p>
                {!settings.secureStorage && (
                  <p className="field-error">{t("Este sistema não oferece armazenamento seguro de segredos: por segurança, a chave não pode ser guardada.")}</p>
                )}
                <input
                  type="password"
                  value={keyDraft}
                  onChange={(e) => setKeyDraft(e.target.value)}
                  placeholder={settings.hasApiKey ? t("Cole uma nova chave para substituir") : "sk-ant-…"}
                  autoComplete="off"
                  spellCheck={false}
                  aria-label={t("API key da Anthropic")}
                />
                <div className="row">
                  <button className="primary" disabled={busy || !keyDraft.trim() || !settings.secureStorage} onClick={() => void saveKey()}>
                    {t("Salvar chave")}
                  </button>
                  <button disabled={busy || (!keyDraft.trim() && !settings.hasApiKey)} onClick={() => void testKey()}>
                    {t("Testar")}
                  </button>
                  <button
                    className="danger"
                    disabled={busy || !settings.hasApiKey}
                    onClick={() => void run(async () => (await clearApiKey(), setStatus({ kind: "ok", text: t("Chave removida deste computador.") })))}
                  >
                    {t("Remover")}
                  </button>
                </div>
                {status && <span className={status.kind === "error" ? "field-error" : "field-hint"}>{status.text}</span>}
                <span className="field-hint">
                  {t("Para criar uma chave:")}{" "}
                  <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noreferrer">
                    console.anthropic.com
                  </a>
                  {t(". O Testar não gasta créditos.")}
                </span>
              </div>
            )}

            {!usingCompat && <div className="field">
              <span className="field-label">{t("Modelo padrão")}</span>
              <ModelSelect
                value={model}
                onChange={(next) => {
                  setModel(next);
                  if (next !== settings.model) void run(() => update({ model: next }));
                }}
                emptyLabel={usingApi ? t("Padrão do Claude") : t("Padrão do Claude Code")}
                showDefaultName
              />
              <span className="field-hint">{t("Vale para os agentes que não escolheram um modelo. O modelo escolhido ao executar tem prioridade.")}</span>
            </div>}


            <GitHubSection />
          </>
        )}

        <details className="settings-credits">
          <summary>{t("Créditos das imagens dos avatares")}</summary>
          <ul>
            {COSMOS_CREDITS.map((c) => (
              <li key={c.what}>
                <strong>{t(c.what)}</strong>: {t(c.who)} ({t(c.license)}). <span className="muted">{c.url}</span>
              </li>
            ))}
          </ul>
          <p className="muted">{t("As imagens foram reduzidas e recortadas em círculo para virar avatar.")}</p>
        </details>

        <div className="modal-actions">
          <button onClick={() => setOpen(false)}>{t("Fechar")}</button>
        </div>
      </div>
    </div>
  );
}
