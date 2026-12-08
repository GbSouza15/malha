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
import type { InstalledClis, Provider, SonarCheckResult } from "../../../shared/api";

const SONAR_DOCKER = "docker run -d --name malha-sonarqube -p 9000:9000 -v malha-sonarqube-data:/opt/sonarqube/data sonarqube:community";
// A mesma coisa já com o plugin de branches da comunidade (a etiqueta da imagem acompanha a versão do SonarQube)
const SONAR_DOCKER_BRANCHES =
  "docker run -d --name malha-sonarqube -p 9000:9000 -v malha-sonarqube-data:/opt/sonarqube/data -v malha-sonarqube-ext:/opt/sonarqube/extensions mc1arke/sonarqube-with-community-branch-plugin:latest";

/** O SonarQube local (Docker) que os agentes usam: endereço, token (cifrado) e análise em branches. */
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
          "Para os agentes analisarem o projeto e corrigirem o que o SonarQube aponta. Use o seu próprio servidor: o Community é grátis e roda no Docker. Sem ele, o Malha funciona igual.",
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
        <span className="field-hint">{t("Para cada execução analisar no seu branch, use a imagem com o plugin de branches da comunidade (os dados ficam nos mesmos volumes):")}</span>
        <code className="mono settings-cmd">{SONAR_DOCKER_BRANCHES}</code>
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
      <SonarParallel busy={busy} run={run} />
    </div>
  );
}

/** O que o servidor disse sobre branches no último teste (o Community só aceita com o plugin da comunidade). */
type BranchSupport = NonNullable<Extract<SonarCheckResult, { ok: true }>["branches"]>;
const branchSupport = (s: BranchSupport): { ok: boolean; text: string } =>
  ({
    native: { ok: true, text: t("Este servidor aceita branches (edição paga).") },
    plugin: { ok: true, text: t("Este servidor aceita branches: o plugin da comunidade está instalado.") },
    none: { ok: false, text: t("Este servidor não aceita branches: é o Community sem o plugin. Com a opção ligada, a análise falha.") },
    unknown: { ok: true, text: t("Não deu para conferir se este servidor aceita branches (o token não pode listar os plugins).") },
  })[s];

/**
 * Várias execuções no mesmo repositório ao mesmo tempo: a fila (uma análise por vez) e os branches (cada execução no
 * seu) são independentes, e cada combinação tem um efeito diferente, explicado embaixo das opções.
 */
function SonarParallel({ busy, run }: { busy: boolean; run: (fn: () => Promise<void>) => Promise<void> }) {
  const sonar = useSettings((s) => s.settings?.sonar);
  const { update, testSonar } = useSettings.getState();
  const [support, setSupport] = useState<BranchSupport | null>(null);
  const hasToken = !!sonar?.hasToken;
  const url = sonar?.url;
  // Confere o servidor ao abrir (uma chamada rápida): diz se a opção de branches vai funcionar
  useEffect(() => {
    if (!hasToken) return setSupport(null);
    let alive = true;
    void testSonar().then((r) => alive && setSupport(r.ok ? (r.branches ?? null) : null)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [hasToken, url, testSonar]);
  if (!sonar) return null;

  const effect = sonar.branches
    ? sonar.queue
      ? t("Isolado e leve: cada execução analisa no seu branch, e um scanner roda por vez.")
      : t("Isolado e em paralelo: cada execução no seu branch, com as análises rodando juntas. Mais rápido com vários agentes, mas vários scanners ao mesmo tempo pesam no computador.")
    : sonar.queue
      ? t("Cada execução lê o próprio resultado, uma de cada vez. Os agentes que consultam o SonarQube antes de trabalhar veem a última análise do projeto, que pode ser de outra execução.")
      : t("Sem isolamento: com várias execuções no mesmo repositório ao mesmo tempo, os resultados de uma podem aparecer para a outra. Bom só se você roda um agente por vez.");

  return (
    <div className="sq-parallel">
      <span className="field-label">{t("Várias execuções ao mesmo tempo")}</span>
      <span className="field-hint">
        {t("Vale quando mais de um agente analisa o mesmo repositório ao mesmo tempo. Repositórios diferentes já ficam em projetos separados no SonarQube.")}
      </span>
      <label className="check">
        <input type="checkbox" checked={sonar.queue} disabled={busy} onChange={(e) => void run(() => update({ sonarQueue: e.target.checked }))} />
        <span>
          <strong>{t("Uma análise por vez (fila)")}</strong>
          <span className="field-hint">
            {t(
              "As análises esperam a vez: cada execução analisa e lê o próprio resultado antes da próxima começar, e o computador não roda vários scanners juntos (cada um é um Java de centenas de MB). O Community já processa uma análise por vez, então a espera é pequena.",
            )}
          </span>
        </span>
      </label>
      <label className="check">
        <input type="checkbox" checked={sonar.branches} disabled={busy} onChange={(e) => void run(() => update({ sonarBranches: e.target.checked }))} />
        <span>
          <strong>{t("Cada execução no seu branch")}</strong>
          <span className="field-hint">
            {t(
              "Isola de verdade: o “antes” fica no branch principal e cada execução analisa no seu, então o que um agente faz nunca aparece para outro. Precisa de um servidor que aceite branches: edição paga, ou o Community com o plugin de branches da comunidade (de terceiros, não da SonarSource; a versão dele tem que ser a mesma do SonarQube).",
            )}
          </span>
          {support && <span className={branchSupport(support).ok || !sonar.branches ? "field-hint" : "field-error"}>{branchSupport(support).text}</span>}
        </span>
      </label>
      <p className="note sq-effect">
        <strong>{t("Como fica:")}</strong> {effect}
      </p>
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
                <SonarSection />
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
