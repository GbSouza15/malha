import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { LOCALES, locale, setLocale, t, type Locale } from "../lib/i18n";
import { useModels } from "../state/models";
import { useSettings } from "../state/settings";
import { ModelSelect } from "./ModelSelect";
import { bridge } from "../lib/bridge";
import { GitHubSection } from "./GitHubSetup";
import { useUi } from "../state/ui";
import { useUpdate } from "../state/update";
import { errorText } from "../lib/errors";
import type { InstalledClis, Provider } from "../../../shared/api";

import { SelectValue } from "./controls";
/** O SonarQube e o ZAP têm uma tela própria (Segurança); aqui fica só o atalho. */
function SecurityLink() {
  const sonar = useSettings((s) => s.settings?.sonar);
  return (
    <div className="field">
      <span className="field-label">{t("SonarQube e ZAP")}</span>
      <span className="field-hint">
        {t("O SonarQube olha o código e o ZAP olha o app rodando. Os dois são opcionais e se configuram na tela Segurança (o escudo no trilho à esquerda).")}
      </span>
      <span className="field-hint">{sonar?.hasToken ? t("SonarQube conectado em {url}.", { url: sonar.url }) : t("SonarQube ainda não conectado.")}</span>
      <button
        className="sq-connect"
        onClick={() => {
          useUi.getState().setSettings(false);
          useUi.getState().openSecurity("sonar");
        }}
      >
        {t("Abrir a tela Segurança")}
      </button>
    </div>
  );
}

type SettingsSection = "ia" | "look" | "window" | "tools" | "about";

export function SettingsDialog() {
  const open = useUi((s) => s.settingsOpen);
  const [section, setSection] = useState<SettingsSection>("ia");
  const setOpen = useUi((s) => s.setSettings);
  const settings = useSettings((s) => s.settings);
  const { load, update, setApiKey, clearApiKey, test } = useSettings.getState();

  const [keyDraft, setKeyDraft] = useState("");
  const [model, setModel] = useState("");
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // Onde estão o Claude Code e o Codex neste computador (procurado a cada abertura: a pessoa pode ter instalado agora).
  const [found, setFound] = useState<InstalledClis | null>(null);

  useEffect(() => {
    if (open) {
      void load();
      setKeyDraft("");
      setStatus(null);
      void bridge.settings.installed().then(setFound, () => setFound({ claude: null, codex: null }));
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

  const provider = settings?.provider ?? "api";
  const usingApi = provider === "api";
  const pick = (p: Provider) => {
    setStatus(null);
    void run(async () => (await update({ provider: p }), await useModels.getState().load(true)));
  };
  /** "Encontrado" / "Não encontrei…" embaixo de cada programa instalado. */
  const where = (path: string | null | undefined, install: string) =>
    found === null ? (
      <span className="field-hint">{t("Procurando neste computador…")}</span>
    ) : path ? (
      <span className="field-hint">
        {t("Encontrado:")} <code>{path}</code>
      </span>
    ) : (
      <span className="field-error">{install}</span>
    );

  const SECTIONS: Array<[SettingsSection, string]> = [
    ["ia", t("Fonte de IA")],
    ["look", t("Aparência")],
    ["window", t("Janela e entalhe")],
    ["tools", t("Integrações")],
    ["about", t("Sobre")],
  ];

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="modal settings-modal" role="dialog" aria-modal="true" aria-label={t("Configurações")}>
        <header className="settings-head">
          <h2>{t("Configurações")}</h2>
          <span className="spacer" />
          <button className="icon-btn" onClick={() => setOpen(false)} aria-label={t("Fechar")} title={t("Fechar (Esc)")}>
            <X size={16} />
          </button>
        </header>
        <div className="settings-body">
          <nav className="settings-nav" aria-label={t("Seções")}>
            {SECTIONS.map(([id, label]) => (
              <button key={id} className={section === id ? "on" : undefined} aria-current={section === id ? "page" : undefined} onClick={() => setSection(id)}>
                {label}
              </button>
            ))}
          </nav>
          <div className="settings-content">
            {!settings ? (
              <p className="muted">{t("Carregando…")}</p>
            ) : section === "ia" ? (
              <>
                  <fieldset className="radios">
                    <legend className="field-label">{t("Fonte de IA")}</legend>
                    <label className="check">
                      <input type="radio" name="provider" checked={provider === "claude-code"} onChange={() => pick("claude-code")} />
                      <span>
                        <strong>{t("Claude Code instalado neste computador")}</strong>
                        <span className="field-hint">
                          {t("O Malha abre o seu Claude Code, com o login que você já fez nele (assinatura Pro, Max ou conta da Anthropic). O Malha não vê nem guarda esse login.")}
                        </span>
                        {provider === "claude-code" && where(found?.claude, t("Não encontrei o Claude Code. Instale pelo PowerShell com: irm https://claude.ai/install.ps1 | iex, e entre com: claude"))}
                      </span>
                    </label>
                    <label className="check">
                      <input type="radio" name="provider" checked={provider === "codex"} onChange={() => pick("codex")} />
                      <span>
                        <strong>{t("Codex instalado neste computador")}</strong>
                        <span className="field-hint">
                          {t("O Malha abre o seu Codex, com o login que você já fez nele (ChatGPT ou chave da OpenAI). Cada agente trabalha sozinho: o Codex ainda não chama os outros do time.")}
                        </span>
                        {provider === "codex" && where(found?.codex, t("Não encontrei o Codex. Instale o app Codex ou rode: npm install -g @openai/codex, e entre com: codex login"))}
                      </span>
                    </label>
                    <label className="check">
                      <input type="radio" name="provider" checked={usingApi} onChange={() => pick("api")} />
                      <span>
                        <strong>{t("Minha API key da Anthropic")}</strong>
                        <span className="field-hint">
                          {t("O uso é cobrado direto na sua conta da Anthropic. A chave fica cifrada neste computador e nunca é enviada à Malha.")}
                        </span>
                      </span>
                    </label>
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

                  {provider !== "codex" && <div className="field">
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
              </>
            ) : section === "look" ? (
              <>
              <label className="field">
                <span className="field-label">Idioma · Language</span>
                <select value={locale()} onChange={(e) => setLocale(e.target.value as Locale)}>
                  <SelectValue />
                  {LOCALES.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.label}
                    </option>
                  ))}
                </select>
                <span className="field-hint">{t("A janela recarrega para trocar o idioma.")}</span>
              </label>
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
              </>
            ) : section === "window" ? (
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

                  <label className="check">
                    <input type="checkbox" checked={settings.background} onChange={(e) => void run(() => update({ background: e.target.checked }))} />
                    <span>
                      <strong>{t("Continuar com a janela fechada")}</strong>
                      <span className="field-hint">
                        {t("Fechar a janela deixa o Malha na bandeja, perto do relógio: os pedidos seguem rodando e uma notificação avisa quando uma sessão precisa de você ou termina. Para sair de vez, use Sair no ícone da bandeja.")}
                      </span>
                    </span>
                  </label>
              </>
            ) : section === "tools" ? (
              <>
                <SecurityLink />
                <GitHubSection />
              </>
            ) : (
              <About />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Versão, atualizações e licença. */
function About() {
  const version = useUpdate((s) => s.info?.version);
  const update = useUpdate((s) => s.status);
  return (
    <div className="settings-about">
      <div className="field">
        <span className="field-label">Malha</span>
        <span className="field-hint">{version ? (/^\d/.test(version) ? `v${version}` : version) : "—"}</span>
      </div>
      <div className="row">
        <button onClick={() => void useUpdate.getState().check()} disabled={update.state === "downloading" || update.state === "available"}>
          {t("Procurar atualizações")}
        </button>
        {update.state === "ready" && (
          <button className="primary" onClick={() => void useUpdate.getState().install()}>
            {t("Atualizar para v{version}", { version: update.version })}
          </button>
        )}
      </div>
      <span className="field-hint">{t("Código aberto, licença Apache-2.0. Seus arquivos e chaves ficam neste computador.")}</span>
    </div>
  );
}
