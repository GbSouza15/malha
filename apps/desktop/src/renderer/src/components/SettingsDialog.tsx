import { useEffect, useState } from "react";
import { COSMOS_CREDITS } from "../lib/cosmos";
import { LOCALES, locale, setLocale, t, type Locale } from "../lib/i18n";
import { useModels } from "../state/models";
import { useSettings } from "../state/settings";
import { ModelSelect } from "./ModelSelect";
import { GitHubSection } from "./GitHubSetup";
import { useUi } from "../state/ui";

const errorText = (err: unknown) => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(err));

const SONAR_DOCKER = "docker run -d --name malha-sonarqube -p 9000:9000 -v malha-sonarqube-data:/opt/sonarqube/data sonarqube:community";

/** Servidor SonarQube da verificação "SonarQube": endereço, token (cifrado) e análise em branches. */
function SonarSection() {
  const sonar = useSettings((s) => s.settings?.sonar);
  const secure = useSettings((s) => s.settings?.secureStorage ?? false);
  const { update, setSonarToken, clearSonarToken, testSonar } = useSettings.getState();
  const [url, setUrl] = useState(sonar?.url ?? "");
  const [token, setToken] = useState("");
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setUrl(sonar?.url ?? ""), [sonar?.url]);
  if (!sonar) return null;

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
  const saveUrl = () => url.trim() !== sonar.url && void run(async () => (await update({ sonarUrl: url }), setStatus(null)));
  const save = () =>
    run(async () => {
      if (url.trim() !== sonar.url) await update({ sonarUrl: url });
      await setSonarToken(token);
      setToken("");
      setStatus({ kind: "ok", text: t("Token guardado, cifrado neste computador.") });
    });
  const test = () =>
    run(async () => {
      setStatus({ kind: "ok", text: t("Conferindo o SonarQube…") });
      const res = await testSonar({ url: url.trim() || undefined, token: token.trim() || undefined });
      setStatus(
        res.ok
          ? { kind: "ok", text: t("Conectado ao SonarQube {version} ({edition}).", { version: res.version, edition: res.edition === "community" ? "Community" : res.edition }) }
          : { kind: "error", text: t("Não conectou: {reason}.", { reason: res.reason }) },
      );
    });

  return (
    <div className="field">
      <span className="field-label">{t("SonarQube (opcional)")}</span>
      <span className="field-hint">
        {t(
          "Para a verificação “SonarQube” e para os agentes corrigirem o que ele aponta. Use o seu próprio servidor: o Community é grátis e roda no Docker. Sem ele, o Malha funciona igual.",
        )}
      </span>
      <button
        className={sonar.hasToken ? "sq-connect" : "primary sq-connect"}
        onClick={() => {
          useUi.getState().setSettings(false);
          useUi.getState().setSonarSetup(true);
        }}
      >
        {sonar.hasToken ? t("Abrir o assistente do SonarQube") : t("Conectar o SonarQube (passo a passo)")}
      </button>
      <details className="sq-alt">
        <summary>{t("Prefere o terminal?")}</summary>
        <code className="mono settings-cmd">{SONAR_DOCKER}</code>
        <span className="field-hint">
          {t(
            "Depois abra o endereço, entre com admin / admin (ele pede para trocar a senha) e gere um token em My Account → Security. A análise usa o SonarScanner, se instalado, ou o Docker.",
          )}
        </span>
      </details>
      <label className="field-sub">
        {t("Endereço")}
        <input value={url} onChange={(e) => setUrl(e.target.value)} onBlur={saveUrl} placeholder="http://localhost:9000" spellCheck={false} aria-label={t("Endereço do SonarQube")} />
      </label>
      <p className="note" aria-live="polite">
        {sonar.hasToken ? (
          <>
            {t("Token guardado:")} <code>{sonar.tokenHint}</code>
          </>
        ) : (
          t("Nenhum token guardado.")
        )}
      </p>
      <input
        type="password"
        value={token}
        onChange={(e) => setToken(e.target.value)}
        placeholder={sonar.hasToken ? t("Cole um novo token para substituir") : "squ_…"}
        autoComplete="off"
        spellCheck={false}
        aria-label={t("Token do SonarQube")}
      />
      <div className="row">
        <button className="primary" disabled={busy || !token.trim() || !secure} onClick={() => void save()}>
          {t("Salvar token")}
        </button>
        <button disabled={busy || (!token.trim() && !sonar.hasToken)} onClick={() => void test()}>
          {t("Testar")}
        </button>
        <button className="danger" disabled={busy || !sonar.hasToken} onClick={() => void run(async () => (await clearSonarToken(), setStatus({ kind: "ok", text: t("Token removido deste computador.") })))}>
          {t("Remover")}
        </button>
      </div>
      {status && <span className={status.kind === "error" ? "field-error" : "field-hint"}>{status.text}</span>}
      <label className="check">
        <input type="checkbox" checked={sonar.branches} disabled={busy} onChange={(e) => void run(() => update({ sonarBranches: e.target.checked }))} />
        <span>
          <strong>{t("Analisar as mudanças num branch separado")}</strong>
          <span className="field-hint">
            {t(
              "Ligue só se o servidor aceita branches (edição paga, ou o Community com o plugin de branches da comunidade). Assim o “antes” fica no branch principal e cada execução ganha o seu branch no SonarQube. Desligado, as duas análises vão para o mesmo projeto e o Malha compara pelos números.",
            )}
          </span>
        </span>
      </label>
    </div>
  );
}

export function SettingsDialog() {
  const open = useUi((s) => s.settingsOpen);
  const setOpen = useUi((s) => s.setSettings);
  const settings = useSettings((s) => s.settings);
  const { load, update, setApiKey, clearApiKey, test } = useSettings.getState();

  const [keyDraft, setKeyDraft] = useState("");
  const [model, setModel] = useState("");
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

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

  const usingApi = (settings?.provider ?? "api") === "api";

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
                <input type="radio" name="provider" checked={usingApi} onChange={() => void run(async () => (await update({ provider: "api" }), await useModels.getState().load(true)))} />
                <span>
                  <strong>{t("Minha API key da Anthropic")}</strong>
                  <span className="field-hint">
                    {t("O uso é cobrado direto na sua conta da Anthropic. A chave fica cifrada neste computador e nunca é enviada à Malha.")}
                  </span>
                </span>
              </label>
              {settings.availableProviders.includes("claude-code") && (
                <label className="check">
                  <input type="radio" name="provider" checked={!usingApi} onChange={() => void run(async () => (await update({ provider: "claude-code" }), await useModels.getState().load(true)))} />
                  <span>
                    <strong>{t("Claude Code instalado neste computador (uso pessoal)")}</strong>
                    <span className="field-hint">
                      {t("Usa o seu login do")} <code>claude</code>
                      {t(". Serve para desenvolver e testar; não deve ser oferecido a clientes.")}
                    </span>
                  </span>
                </label>
              )}
            </fieldset>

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

            <div className="field">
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
            </div>

            <SonarSection />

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
