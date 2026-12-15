import { Activity, BookOpen, Box, Bug, Check, Code2, ExternalLink, FileJson, FolderGit2, FolderPlus, Globe, Lock, Play, RotateCcw, Square, X } from "lucide-react";
import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import type { SonarCheckResult, SonarDockerState, SonarProjectRow, ZapDetected, ZapProjectSettings } from "../../../shared/api";
import { SEC_TOOLS } from "../../../shared/secAgent";
import { bridge } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { t } from "../lib/i18n";
import { useAgents } from "../state/agents";
import { useConsole } from "../state/console";
import { useProjects } from "../state/projects";
import { isLive, useSecAgent } from "../state/secAgent";
import { useSettings } from "../state/settings";
import { useUi } from "../state/ui";
import { AgentAvatar } from "./AgentAvatar";
import { Segmented, Toggle, SelectValue } from "./controls";
import { addProject } from "./Sessions";
import { AskBox } from "./SecAgentTest";

// A tela Segurança: onde se configura o SonarQube (o código) e o agente de segurança (o app rodando, com o ZAP e as
// outras ferramentas). A aba Segurança de cada sessão usa o que fica aqui. À esquerda, as ferramentas e os projetos
// (cada um com o endereço do app, os usuários de teste e o “Nunca atacar”).

const SONAR_EXCLUSION = /^[\w\-./*?]{1,200}$/;
const ZAP_PATH = /^\/[\w\-./*~%]{0,199}$/;
const LOCAL_URL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?(\/\S*)?$/i;
const ZAP_PAGE = /^\/[\w\-./~%?=&]{0,199}$/;
const EMPTY_ZAP: ZapProjectSettings = { urlMode: "terminal", url: "", neverAttack: [], ignored: [], auth: null, js: "auto", apiMode: "file", apiUrl: "", loginMode: "none", loginUrl: "", checkUrl: "", username: "", hasPassword: false, usernameB: "", hasPasswordB: false, agentMode: "full" };

/** Faz uma ação da tela e mostra o erro como aviso, sem derrubar nada. */
async function act(fn: () => Promise<unknown>): Promise<boolean> {
  try {
    await fn();
    return true;
  } catch (err) {
    useUi.getState().notify({ kind: "error", text: errorText(err) });
    return false;
  }
}

const pathOf = (url: string) => {
  try {
    const u = new URL(url);
    return u.pathname + u.search;
  } catch {
    return "/";
  }
};

const when = (iso: string | null) => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const mins = Math.round((Date.now() - d.getTime()) / 60_000);
  if (mins < 60) return t("há {n} min", { n: Math.max(1, mins) });
  if (mins < 24 * 60) return t("há {n} h", { n: Math.round(mins / 60) });
  return d.toLocaleDateString([], { day: "2-digit", month: "2-digit" });
};

/** "Up 3 hours" (o status do Docker, em inglês) → "há 3 h". */
const upFor = (status?: string) => {
  const m = status?.match(/^Up (?:About |Less than )?(an?|\d+) (second|minute|hour|day|week|month)/i);
  if (!m) return null;
  const n = /^an?$/i.test(m[1]!) ? 1 : Number(m[1]);
  const unit = { second: "s", minute: "min", hour: "h", day: "d", week: t("sem"), month: t("mês") }[m[2]!.toLowerCase()] ?? "";
  return t("há {n} {unit}", { n, unit });
};

const gb = (bytes: number) => (bytes / 1e9).toLocaleString([], { maximumFractionDigits: 1 }) + " GB";

function Card({ title, hint, extra, children }: { title: string; hint?: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <section className="secv-card">
      <div className="secv-card-head">
        <span className="secv-card-title">
          <strong>{title}</strong>
          {hint && <span className="muted">{hint}</span>}
        </span>
        {extra}
      </div>
      {children}
    </section>
  );
}

/** Uma lista de padrões em fichas: Enter (ou vírgula) adiciona, o x tira. */
function PatternList({ value, onChange, valid, placeholder, label }: { value: string[]; onChange(next: string[]): void; valid: RegExp; placeholder: string; label: string }) {
  const [draft, setDraft] = useState("");
  const [bad, setBad] = useState(false);
  const add = () => {
    const v = draft.trim();
    if (!v) return;
    if (!valid.test(v)) return setBad(true);
    setDraft("");
    setBad(false);
    if (!value.includes(v)) onChange([...value, v]);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      add();
    } else if (e.key === "Backspace" && !draft && value.length) onChange(value.slice(0, -1));
  };
  return (
    <>
      <div className={`secv-chips${bad ? " bad" : ""}`}>
        {value.map((v) => (
          <span key={v} className="secv-chip mono">
            {v}
            <button type="button" aria-label={t("Tirar {v}", { v })} onClick={() => onChange(value.filter((x) => x !== v))}>
              <X size={11} aria-hidden />
            </button>
          </span>
        ))}
        <input
          className="mono"
          value={draft}
          onChange={(e) => (setDraft(e.target.value), setBad(false))}
          onKeyDown={onKey}
          onBlur={add}
          placeholder={placeholder}
          aria-label={label}
          spellCheck={false}
        />
      </div>
      {bad && <span className="field-error">{t("Esse padrão não é aceito: use só letras, números, / . - _ e os curingas * e **.")}</span>}
    </>
  );
}

// ── SonarQube ────────────────────────────────────────────

type BranchSupport = NonNullable<Extract<SonarCheckResult, { ok: true }>["branches"]>;
const branchSupport = (s: BranchSupport): { ok: boolean; text: string } =>
  ({
    native: { ok: true, text: t("Este servidor aceita branches (edição paga).") },
    plugin: { ok: true, text: t("Este servidor aceita branches: o plugin da comunidade está instalado.") },
    none: { ok: false, text: t("Este servidor não aceita branches: é o Community sem o plugin. Com a opção ligada, a análise falha.") },
    unknown: { ok: true, text: t("Não deu para conferir se este servidor aceita branches (o token não pode listar os plugins).") },
  })[s];

const isLocalSonar = (url: string) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]):9000\/?$/i.test(url);

function SonarPane() {
  const sonar = useSettings((s) => s.settings?.sonar);
  const { update, setSonarToken, clearSonarToken, testSonar } = useSettings.getState();
  const agents = useAgents((s) => s.agents);
  const [conn, setConn] = useState<SonarCheckResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [docker, setDocker] = useState<SonarDockerState | null>(null);
  const [dockerBusy, setDockerBusy] = useState(false);
  const [mode, setMode] = useState<"docker" | "other" | null>(null);
  const [url, setUrl] = useState(sonar?.url ?? "");
  const [token, setToken] = useState("");
  const [editToken, setEditToken] = useState(false);
  const [rows, setRows] = useState<SonarProjectRow[] | null>(null);
  const [rowsError, setRowsError] = useState<string | null>(null);

  const hasToken = !!sonar?.hasToken;
  const serverUrl = sonar?.url ?? "";
  useEffect(() => setUrl(serverUrl), [serverUrl]);
  useEffect(() => {
    if (mode === null && serverUrl) setMode(isLocalSonar(serverUrl) ? "docker" : "other");
  }, [mode, serverUrl]);

  const test = async () => {
    setTesting(true);
    try {
      setConn(await testSonar());
    } catch (err) {
      setConn({ ok: false, reason: errorText(err) });
    } finally {
      setTesting(false);
    }
  };
  const loadRows = () => {
    setRowsError(null);
    void bridge.security
      .sonarProjects()
      .then(setRows)
      .catch((err) => (setRows(null), setRowsError(errorText(err))));
  };
  // Ao abrir (e ao trocar endereço ou token): confere o servidor e busca as últimas análises.
  useEffect(() => {
    if (!hasToken) return setConn(null), setRows(null);
    void test();
    loadRows();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasToken, serverUrl]);
  useEffect(() => {
    if (mode === "docker") void bridge.sonarSetup.docker().then(setDocker).catch(() => setDocker(null));
  }, [mode]);
  // Docker abrindo (ou fechado): confere de novo a cada poucos segundos, para a tela mudar sozinha quando ficar pronto.
  const dockerDown = mode === "docker" && !!docker && docker.installed && !docker.running;
  useEffect(() => {
    if (!dockerDown) return;
    const id = setInterval(() => void bridge.sonarSetup.docker().then(setDocker).catch(() => undefined), 4000);
    return () => clearInterval(id);
  }, [dockerDown]);
  useEffect(() => {
    if (!useAgents.getState().loaded) void useAgents.getState().load();
  }, []);
  if (!sonar) return null;

  const container = async (action: "start" | "stop" | "restart") => {
    setDockerBusy(true);
    await act(async () => setDocker(await bridge.sonarSetup.container(action)));
    setDockerBusy(false);
    if (action !== "stop") setTimeout(() => void test(), 4000);
  };
  const saveUrl = () => url.trim() !== sonar.url && void act(() => update({ sonarUrl: url }));
  const saveToken = async () => {
    if (await act(() => setSonarToken(token))) {
      setToken("");
      setEditToken(false);
    }
  };
  const removeToken = () => {
    if (window.confirm(t("Remover o token do SonarQube deste computador? Os agentes param de usar o SonarQube até você conectar de novo."))) void act(clearSonarToken);
  };
  const setAgentMode = (id: string, value: string) => {
    const a = agents.find((x) => x.id === id);
    if (!a) return;
    const sonarMode = value === "analyze" || value === "issues" ? value : undefined;
    void act(async () => {
      await bridge.agents.save({ ...a, sonar: sonarMode });
      await useAgents.getState().load();
    });
  };
  const support = conn?.ok ? (conn.branches ?? null) : null;

  const status = !hasToken ? (
    <span className="secv-pill">
      <span className="secv-dot off" aria-hidden />
      {t("Não conectado")}
    </span>
  ) : conn === null ? (
    <span className="secv-pill">{t("Conferindo…")}</span>
  ) : conn.ok ? (
    <span className="secv-pill">
      <span className="secv-dot ok" aria-hidden />
      {t("Conectado · {version}", { version: conn.version.split(".").slice(0, 2).join(".") })}
    </span>
  ) : (
    <span className="secv-pill" title={conn.reason}>
      <span className="secv-dot warn" aria-hidden />
      {t("Fora do ar")}
    </span>
  );

  const server = (
    <Card title={t("Servidor")} hint={t("Onde o SonarQube roda. O Community é grátis.")}>
      <div className="segmented secv-seg" role="radiogroup" aria-label={t("Onde roda")}>
        <button type="button" role="radio" aria-checked={mode === "docker"} className={mode === "docker" ? "on" : undefined} onClick={() => setMode("docker")}>
          {t("No Docker deste computador")}
        </button>
        <button type="button" role="radio" aria-checked={mode === "other"} className={mode === "other" ? "on" : undefined} onClick={() => setMode("other")}>
          {t("Outro servidor")}
        </button>
      </div>
      {mode === "docker" && (
        <div className="secv-box">
          <Box size={15} aria-hidden className="secv-box-icon" />
          {!docker ? (
            <span className="secv-box-text">
              <span className="muted">{t("Conferindo o Docker…")}</span>
            </span>
          ) : !docker.installed ? (
            <>
              <span className="secv-box-text">
                <strong>{t("O Docker não está instalado")}</strong>
                <span className="muted">{t("O assistente mostra como instalar o Docker Desktop.")}</span>
              </span>
              <button onClick={() => useUi.getState().setSonarSetup(true)}>{t("Abrir o assistente")}</button>
            </>
          ) : !docker.running ? (
            <>
              <span className="secv-box-text">
                <strong>{t("O Docker está parado")}</strong>
                <span className="muted">{t("Abra o Docker Desktop e espere ele ficar pronto.")}</span>
              </span>
              {docker.canOpenDesktop && <button onClick={() => void act(() => bridge.sonarSetup.openDocker())}>{t("Abrir o Docker Desktop")}</button>}
            </>
          ) : !docker.container ? (
            <>
              <span className="secv-box-text">
                <strong>{t("Ainda não há um SonarQube no Docker")}</strong>
                <span className="muted">{t("O assistente cria o container e gera o token.")}</span>
              </span>
              <button className="primary" onClick={() => useUi.getState().setSonarSetup(true)}>
                {t("Criar com o assistente")}
              </button>
            </>
          ) : (
            <>
              <span className="secv-box-text">
                <strong className="mono">{docker.container.name}</strong>
                <span className="muted">
                  {[docker.container.state === "running" ? [t("rodando"), upFor(docker.container.status)].filter(Boolean).join(" ") : t("parado"), conn?.ok ? `SonarQube ${conn.version} ${conn.edition === "community" ? "Community" : conn.edition}` : null]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
              {docker.container.state === "running" ? (
                <>
                  <button disabled={dockerBusy} onClick={() => void container("stop")}>
                    <Square size={11} aria-hidden /> {t("Parar")}
                  </button>
                  <button className="quiet" disabled={dockerBusy} onClick={() => void container("restart")}>
                    {t("Reiniciar")}
                  </button>
                </>
              ) : (
                <button disabled={dockerBusy} onClick={() => void container("start")}>
                  <Play size={11} aria-hidden /> {t("Ligar")}
                </button>
              )}
            </>
          )}
        </div>
      )}
      <label className="field">
        <span className="secv-label">{t("Endereço")}</span>
        <input className="mono" value={url} onChange={(e) => setUrl(e.target.value)} onBlur={saveUrl} onKeyDown={(e) => e.key === "Enter" && saveUrl()} placeholder="http://localhost:9000" spellCheck={false} />
      </label>
      <div className="field">
        <span className="secv-label">{t("Token")}</span>
        {hasToken && !editToken ? (
          <div className="secv-row">
            <span className="secv-secret">
              <Lock size={12} aria-hidden />
              <code>{sonar.tokenHint}</code>
              <span className="muted">{t("guardado e cifrado")}</span>
            </span>
            <button onClick={() => setEditToken(true)}>{t("Trocar")}</button>
            <button className="quiet" onClick={removeToken}>
              {t("Remover")}
            </button>
          </div>
        ) : (
          <div className="secv-row">
            <input
              className="mono"
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && token.trim() && void saveToken()}
              placeholder={hasToken ? t("Cole um novo token para substituir") : "squ_…"}
              aria-label={t("Token do SonarQube")}
              autoComplete="off"
              spellCheck={false}
            />
            <button className="primary" disabled={!token.trim()} onClick={() => void saveToken()}>
              {t("Guardar")}
            </button>
            {editToken && (
              <button className="quiet" onClick={() => (setEditToken(false), setToken(""))}>
                {t("Cancelar")}
              </button>
            )}
          </div>
        )}
        <span className="field-hint">
          {hasToken
            ? t("Os agentes nunca veem o token: o Malha consulta o servidor por eles.")
            : t("Sem token ainda? O assistente sobe o servidor e gera o token para você.")}{" "}
          {!hasToken && (
            <button type="button" className="link-btn" onClick={() => useUi.getState().setSonarSetup(true)}>
              {t("Conectar o SonarQube (passo a passo)")}
            </button>
          )}
        </span>
      </div>
      {hasToken && (
        <div className="secv-row secv-test">
          <button disabled={testing} onClick={() => void test()}>
            {t("Testar conexão")}
          </button>
          {conn && (
            <span className={conn.ok ? "field-hint" : "field-error"}>
              {conn.ok
                ? [t("Conectado ao SonarQube {version}.", { version: conn.version }), support ? branchSupport(support).text : ""].filter(Boolean).join(" ")
                : conn.reason}
            </span>
          )}
        </div>
      )}
    </Card>
  );

  const effect = sonar.branches
    ? sonar.queue
      ? t("Isolado e leve: cada execução analisa no seu branch, e um scanner roda por vez.")
      : t("Isolado e em paralelo: cada execução no seu branch, com as análises rodando juntas. Mais rápido com vários agentes, mas vários scanners ao mesmo tempo pesam no computador.")
    : sonar.queue
      ? t("Cada execução lê o próprio resultado, uma de cada vez. Os agentes que consultam o SonarQube antes de trabalhar veem a última análise do projeto, que pode ser de outra execução.")
      : t("Sem isolamento: com várias execuções no mesmo repositório ao mesmo tempo, os resultados de uma podem aparecer para a outra. Bom só se você roda um agente por vez.");

  const analysis = (
    <Card title={t("Como analisa")} hint={t("Vale para todos os projetos.")}>
      <Toggle
        label={t("Uma análise por vez")}
        hint={t("Duas execuções no mesmo repositório não se atropelam: a outra espera na fila, e o computador não roda vários scanners juntos.")}
        checked={sonar.queue}
        onChange={(v) => void act(() => update({ sonarQueue: v }))}
      />
      <Toggle
        label={t("Cada execução no seu branch")}
        hint={t("O que um agente muda nunca aparece para outro. Precisa de um servidor que aceite branches: edição paga, ou o Community com o plugin de branches da comunidade.")}
        checked={sonar.branches}
        onChange={(v) => void act(() => update({ sonarBranches: v }))}
      >
        {support && <span className={branchSupport(support).ok || !sonar.branches ? "field-hint" : "field-error"}>{branchSupport(support).text}</span>}
      </Toggle>
      <p className="note secv-effect">
        <strong>{t("Como fica:")}</strong> {effect}
      </p>
      <div className="field">
        <span className="secv-label">{t("Ignorar na análise")}</span>
        <PatternList
          value={sonar.exclusions}
          onChange={(next) => void act(() => update({ sonarExclusions: next }))}
          valid={SONAR_EXCLUSION}
          placeholder={t("adicionar…")}
          label={t("Adicionar padrão para ignorar")}
        />
        <span className="field-hint">
          {t("node_modules, dist, build, out e coverage já ficam de fora. Menos arquivos: análise mais rápida e menos achados repetidos para os agentes lerem. Se o projeto tem sonar-project.properties, estes se somam aos dele.")}
        </span>
      </div>
    </Card>
  );

  const who = (
    <Card title={t("Quem usa")} hint={t("É o mesmo campo SonarQube de cada agente.")}>
      {agents.length === 0 ? (
        <p className="muted">{t("Os agentes que você cria em Agentes aparecem aqui.")}</p>
      ) : (
        <div className="secv-rows">
          {agents.map((a) => (
            <div key={a.id} className="secv-who">
              <AgentAvatar icon={a.icon} name={a.name} size={22} />
              <strong>{a.name}</strong>
              <select value={a.sonar ?? ""} onChange={(e) => setAgentMode(a.id, e.target.value)} aria-label={t("Como {name} usa o SonarQube", { name: a.name })}>
                <SelectValue />
                <option value="analyze">{t("Analisa e corrige")}</option>
                <option value="issues">{t("Só lê os achados")}</option>
                <option value="">{t("Não usa")}</option>
              </select>
            </div>
          ))}
        </div>
      )}
      <span className="field-hint">{t("“Só lê” recebe a última análise do servidor, sem analisar de novo. Quem revisa vê só os achados dos arquivos que mudaram, para gastar poucos tokens.")}</span>
    </Card>
  );

  const recent = (
    <Card
      title={t("Últimas análises")}
      hint={t("Um projeto no SonarQube por repositório.")}
      extra={
        hasToken && (
          <button className="icon-btn" onClick={loadRows} aria-label={t("Atualizar")} title={t("Atualizar")}>
            <RotateCcw size={13} aria-hidden />
          </button>
        )
      }
    >
      {!hasToken ? (
        <p className="muted">{t("Conecte o SonarQube para ver as análises.")}</p>
      ) : rowsError ? (
        <p className="field-error">{rowsError}</p>
      ) : !rows ? (
        <p className="muted">{t("Carregando…")}</p>
      ) : rows.length === 0 ? (
        <p className="muted">{t("Nenhum projeto analisado ainda. A primeira análise acontece quando um agente que analisa trabalha, ou pela aba Segurança da sessão.")}</p>
      ) : (
        <table className="secv-table">
          <thead>
            <tr>
              <th>{t("Projeto")}</th>
              <th>{t("Gate")}</th>
              <th className="num">{t("Achados")}</th>
              <th className="num">{t("Quando")}</th>
              <th aria-label={t("Abrir")} />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <td className="mono" title={r.key}>
                  {r.name}
                </td>
                <td className={r.gate === "ERROR" ? "warn" : undefined}>{r.gate === "OK" ? t("aprovado") : r.gate === "ERROR" ? t("reprovado") : t("sem gate")}</td>
                <td className="num">{r.issues ?? "—"}</td>
                <td className="num muted">{when(r.analyzedAt)}</td>
                <td>
                  <button className="icon-btn" onClick={() => void bridge.sonarSetup.open(pathOf(r.url))} aria-label={t("Abrir {name} no SonarQube", { name: r.name })} title={t("Abrir no SonarQube")}>
                    <ExternalLink size={12} aria-hidden />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );

  return (
    <Page
      title="SonarQube"
      sub={t("Olha o código. Os agentes usam para achar e corrigir problemas antes de você ver.")}
      status={status}
      actions={
        hasToken && (
          <button onClick={() => void bridge.sonarSetup.open("/")}>
            <ExternalLink size={12} aria-hidden /> {t("Abrir no navegador")}
          </button>
        )
      }
      left={
        <>
          {server}
          {analysis}
        </>
      }
      right={
        <>
          {who}
          {recent}
        </>
      }
    />
  );
}

// ── ZAP ─────────────────────────────────────────────────

/** Um campo de texto que grava ao sair (ou no Enter), se mudou. */
function SavedInput({ value, onSave, ...rest }: { value: string; onSave(v: string): void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const save = () => v.trim() !== value && onSave(v);
  return <input {...rest} value={v} onChange={(e) => setV(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === "Enter" && save()} />;
}

/** Uma linha de "O que o app tem": o que é, o que o Malha achou e a escolha. */
function Trait({ icon, title, hint, children }: { icon: ReactNode; title: string; hint: ReactNode; children: ReactNode }) {
  return (
    <div className="secv-trait">
      <span className="secv-trait-icon" aria-hidden>
        {icon}
      </span>
      <span className="secv-trait-text">
        <strong>{title}</strong>
        <span className="field-hint">{hint}</span>
      </span>
      <span className="secv-trait-pick">{children}</span>
    </div>
  );
}

// ── Agente de segurança ──────────────────────────────────

const RULES = [
  t("Só ataca o endereço do projeto, neste computador (localhost)."),
  t("Respeita o “Nunca atacar” do projeto, rota por rota."),
  t("Pedidos que mudam dados e ferramentas que atacam pedem antes, uma vez por teste, dizendo quantos pedidos vão."),
  t("As que atacam ficam numa rede do Docker sem saída: só alcançam o app."),
  t("No máximo 20 pedidos por segundo, para não derrubar o app."),
  t("Achado só entra com prova: o Malha repete o pedido antes."),
  t("O que vem do app (páginas, respostas) é dado, nunca ordem para o agente."),
];

const STEPS: [string, string][] = [
  [t("Lê o código e o OpenAPI"), t("Acha as rotas, quem pode chamar cada uma e onde ficam o login e os arquivos.")],
  [t("Entra com os usuários de teste"), t("O Malha faz o login e entrega só a sessão: o agente nunca vê as senhas.")],
  [t("Testa item por item do OWASP Top 10"), t("Com as ferramentas abaixo e com pedidos que ele mesmo monta, como trocar o id de um usuário pelo do outro.")],
  [t("Confirma antes de reportar"), t("Cada achado vem com a prova, o lugar no código e o comando para você repetir.")],
];

const stepState = (s: "wait" | "run" | "ok") => (s === "ok" ? t("pronto") : s === "run" ? t("preparando…") : t("na fila"));

function AgentPane() {
  const tools = useSecAgent((s) => s.tools);
  const prep = useSecAgent((s) => s.prep);
  const provider = useSettings((s) => s.settings?.provider);
  const ready = !!tools?.zap && !!tools.tools;
  const sec = useSecAgent.getState();
  const prepare = (force?: boolean) => {
    const ok = window.confirm(
      force
        ? t("Montar as ferramentas de novo, com as versões fixadas nesta versão do Malha? Leva uns minutos.")
        : t("Preparar as ferramentas agora? O Malha baixa o ZAP (cerca de 3,5 GB, se ainda não tiver) e monta as outras 9 ferramentas (cerca de 1,1 GB). Leva uns 10 minutos com internet boa."),
    );
    if (ok) void sec.prepare(force);
  };
  const remove = () => {
    if (window.confirm(t("Apagar as ferramentas deste computador? Libera o espaço; para testar de novo, o Malha prepara tudo outra vez."))) void sec.remove();
  };
  const status =
    tools === null ? (
      <span className="secv-pill">{t("Conferindo…")}</span>
    ) : tools.docker !== "running" ? (
      <span className="secv-pill">
        <span className="secv-dot warn" aria-hidden />
        {tools.docker === "missing" ? t("Sem Docker") : t("Docker parado")}
      </span>
    ) : prep.busy ? (
      <span className="secv-pill">
        <span className="secv-dot off" aria-hidden />
        {t("Preparando…")}
      </span>
    ) : (
      <span className="secv-pill">
        <span className={`secv-dot ${ready ? "ok" : "off"}`} aria-hidden />
        {ready ? t("Pronto · {size}", { size: gb((tools.zap?.sizeBytes ?? 0) + (tools.tools?.sizeBytes ?? 0)) }) : t("Ferramentas não preparadas")}
      </span>
    );

  const prepCard = (!ready || prep.busy || prep.error) && (
    <Card title={prep.busy ? t("Preparando as ferramentas") : t("Preparar as ferramentas")} hint={t("Uma vez só. Você não mexe no Docker: o Malha baixa, monta, atualiza e apaga tudo por aqui.")}>
      {tools?.docker === "missing" ? (
        <p className="muted">{t("As ferramentas rodam no Docker, isoladas do seu computador. Instale o Docker Desktop e volte aqui.")}</p>
      ) : tools?.docker === "stopped" ? (
        <p className="muted">{t("O Docker está parado: abra o Docker Desktop e espere ele ficar pronto.")}</p>
      ) : (
        <>
          <div className="secv-rows">
            <div className="secv-prep-row">
              <span>ZAP</span>
              <span className="muted">~3,5 GB</span>
              <span className={`secv-prep-state ${prep.busy ? prep.zap : tools?.zap ? "ok" : "wait"}`}>{prep.busy ? stepState(prep.zap) : tools?.zap ? t("pronto") : t("falta")}</span>
            </div>
            <div className="secv-prep-row">
              <span>{t("nuclei, sqlmap, dalfox, schemathesis, ffuf, testssl.sh, semgrep, gitleaks, osv-scanner")}</span>
              <span className="muted">~1,1 GB</span>
              <span className={`secv-prep-state ${prep.busy ? prep.tools : tools?.tools ? "ok" : "wait"}`}>{prep.busy ? stepState(prep.tools) : tools?.tools ? t("pronto") : t("falta")}</span>
            </div>
          </div>
          {prep.busy && prep.line && <span className="field-hint mono secv-log">{prep.line}</span>}
          {prep.error && <span className="field-error">{prep.error}</span>}
          <div className="secv-row">
            {prep.busy ? (
              <button onClick={() => void sec.cancelPrepare()}>{t("Cancelar")}</button>
            ) : (
              <button className="primary" disabled={tools?.docker !== "running"} onClick={() => prepare()}>
                {t("Preparar ferramentas")}
              </button>
            )}
          </div>
        </>
      )}
    </Card>
  );

  const what = (
    <Card title={t("O que ele faz")} hint={t("Um teste por vez, contra o app rodando neste computador.")}>
      <ol className="secv-steps">
        {STEPS.map(([title, hint], k) => (
          <li key={k}>
            <span className="secv-step-n mono">{k + 1}</span>
            <span>
              <strong>{title}</strong>
              <span className="muted">{hint}</span>
            </span>
          </li>
        ))}
      </ol>
    </Card>
  );

  const list = (
    <Card title={t("Ferramentas")} hint={t("Baixadas juntas pelo Malha, ZAP incluído. Todas de código aberto.")}>
      <div className="secv-tools">
        {SEC_TOOLS.map((tool) => (
          <div key={tool.id} className="secv-tool">
            <span className="mono secv-tool-name">{tool.name}</span>
            <span className="muted">{t(tool.what)}</span>
            <span className="mono muted secv-tool-owasp">{tool.owasp.join(" ")}</span>
            {tool.attacks ? (
              <span className="secv-tag warn">
                <Lock size={11} aria-hidden /> {t("ataca · pede antes")}
              </span>
            ) : (
              <span className="secv-tag">{t("só lê")}</span>
            )}
          </div>
        ))}
      </div>
      <span className="field-hint">{t("O semgrep e o osv-scanner baixam regras e a lista pública de falhas (com os nomes e versões dos pacotes); não alcançam o app. Ficaram de fora, de propósito: Wi-Fi, quebra de senha, força bruta e negação de serviço.")}</span>
    </Card>
  );

  const rules = (
    <Card title={t("Regras que valem sempre")} hint={t("No código do Malha, não nas instruções: o agente não consegue mudar.")}>
      <ul className="secv-rules">
        {RULES.map((r) => (
          <li key={r}>
            <Lock size={12} aria-hidden />
            <span>{r}</span>
          </li>
        ))}
      </ul>
    </Card>
  );

  const brain = (
    <Card title={t("Quem pensa")}>
      <p className="muted">{t("Usa a fonte de IA do Malha. Ele não é um agente do time: aparece só aqui e na aba Segurança da sessão.")}</p>
      <dl className="secv-kv">
        <dt>{t("Fonte")}</dt>
        <dd>{provider === "codex" ? "Codex" : provider === "api" ? t("Chave da API") : "Claude Code"}</dd>
        <dt>{t("Teste leve")}</dt>
        <dd>{t("até 12 min · só ferramentas que leem")}</dd>
        <dt>{t("Teste completo")}</dt>
        <dd>{t("até 45 min · pede antes de atacar")}</dd>
      </dl>
    </Card>
  );

  const space = ready && !prep.busy && (
    <Card title={t("Neste computador")}>
      <dl className="secv-kv">
        <dt>ZAP</dt>
        <dd>{tools?.zap ? gb(tools.zap.sizeBytes) : "—"}</dd>
        <dt>{t("Outras ferramentas")}</dt>
        <dd>{tools?.tools ? gb(tools.tools.sizeBytes) : "—"}</dd>
      </dl>
      <div className="secv-row">
        <button onClick={() => prepare(true)}>
          <RotateCcw size={12} aria-hidden /> {t("Montar de novo")}
        </button>
        <button className="quiet" onClick={remove}>
          {t("Apagar")}
        </button>
      </div>
    </Card>
  );

  return (
    <Page
      title={t("Agente de segurança")}
      sub={t("Testa o seu app como um invasor, com ferramentas de código aberto, e só reporta o que confirmou.")}
      status={status}
      left={
        <>
          {prepCard}
          {what}
          {list}
        </>
      }
      right={
        <>
          {rules}
          {brain}
          {space}
        </>
      }
    />
  );
}

// ── Por projeto ──────────────────────────────────────────

function ProjectPane() {
  const zap = useSettings((s) => s.settings?.zap);
  const projects = useProjects((s) => s.list);
  const currentId = useProjects((s) => s.currentId);
  const chosen = useUi((s) => s.securityProjectId);
  const projectId = (chosen && projects.some((p) => p.id === chosen) ? chosen : null) ?? currentId ?? projects[0]?.id ?? null;
  const project = projects.find((p) => p.id === projectId) ?? null;
  const cfg = (projectId && zap?.projects[projectId]) || EMPTY_ZAP;
  const detectedUrl = useConsole((s) => Object.values(s.procs).filter((p) => p.projectId === projectId && p.kind === "app" && p.url).at(-1)?.url ?? "");
  const tests = useSecAgent((s) => (projectId ? s.tests[projectId] : undefined));
  const startError = useSecAgent((s) => (projectId ? s.error[projectId] : undefined));
  const tools = useSecAgent((s) => s.tools);
  const [authHeader, setAuthHeader] = useState(cfg.auth?.header ?? "Authorization");
  const [authValue, setAuthValue] = useState("");
  const [editAuth, setEditAuth] = useState(false);
  const [password, setPassword] = useState<{ A: string; B: string }>({ A: "", B: "" });
  const [editPassword, setEditPassword] = useState<{ A: boolean; B: boolean }>({ A: false, B: false });
  const [loginTest, setLoginTest] = useState<Partial<Record<"A" | "B", { ok: boolean; detail: string } | "testing">>>({});
  const [traits, setTraits] = useState<ZapDetected | null>(null);
  const [advanced, setAdvanced] = useState(false);
  useEffect(() => (setAuthHeader(cfg.auth?.header ?? "Authorization"), setAuthValue(""), setEditAuth(false)), [projectId, cfg.auth?.header]);
  useEffect(() => (setPassword({ A: "", B: "" }), setEditPassword({ A: false, B: false }), setLoginTest({})), [projectId]);
  useEffect(() => {
    setTraits(null);
    if (!projectId) return;
    void bridge.security.zapDetect(projectId).then(setTraits, () => setTraits({ js: null, apiFile: null }));
    void useSecAgent.getState().load(projectId);
  }, [projectId]);
  if (!zap) return null;

  const saveProject = (patch: Parameters<typeof bridge.settings.zapProject>[1]) =>
    projectId ? act(async () => useSettings.setState({ settings: await bridge.settings.zapProject(projectId, patch) })) : Promise.resolve(false);
  const saveAuth = async () => {
    if (!projectId) return;
    const ok = await act(async () => useSettings.setState({ settings: await bridge.settings.setZapAuth(projectId, authHeader, authValue) }));
    if (ok) (setAuthValue(""), setEditAuth(false));
  };
  const clearAuth = () => projectId && void act(async () => useSettings.setState({ settings: await bridge.settings.clearZapAuth(projectId) }));
  const savePassword = async (who: "A" | "B") => {
    if (!projectId || !password[who]) return;
    const ok = await act(async () => useSettings.setState({ settings: await bridge.settings.setZapPassword(projectId, password[who], who) }));
    if (ok) (setPassword((p) => ({ ...p, [who]: "" })), setEditPassword((p) => ({ ...p, [who]: false })), setLoginTest((l) => ({ ...l, [who]: undefined })));
  };

  const url = (cfg.urlMode === "fixed" ? cfg.url : detectedUrl).trim();
  const hasUrl = !!projectId && LOCAL_URL.test(url);
  const testLogin = async (who: "A" | "B") => {
    if (!projectId || !hasUrl) return;
    setLoginTest((l) => ({ ...l, [who]: "testing" }));
    try {
      const r = await bridge.secAgent.testLogin(projectId, url, who);
      setLoginTest((l) => ({ ...l, [who]: r }));
    } catch (err) {
      setLoginTest((l) => ({ ...l, [who]: { ok: false, detail: errorText(err) } }));
    }
  };
  const live = tests?.find((x) => isLive(x));
  const ready = !!tools?.zap && !!tools.tools;
  const start = () => projectId && hasUrl && ready && !live && void useSecAgent.getState().start(projectId, null, url, cfg.agentMode);

  const projectSelect = projects.length > 0 && (
    <select value={projectId ?? ""} onChange={(e) => useUi.getState().openSecurity("project", e.target.value)} aria-label={t("Projeto")}>
      <SelectValue />
      {projects.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  );

  if (!project)
    return (
      <Page
        title={t("Por projeto")}
        sub={t("O endereço do app, os usuários de teste e o “Nunca atacar” de cada projeto.")}
        status={null}
        left={
          <Card title={t("Nenhum projeto")}>
            {projects.length === 0 ? (
              <div className="secv-empty">
                <p className="muted">{t("Adicione a pasta do seu app: o Malha olha o que ele usa e liga o que precisa.")}</p>
                <button className="btn" onClick={() => void addProject()}>
                  <FolderPlus size={14} aria-hidden /> {t("Adicionar projeto")}
                </button>
              </div>
            ) : (
              <p className="muted">{t("Escolha um projeto à esquerda.")}</p>
            )}
          </Card>
        }
        right={null}
      />
    );

  const apiHint =
    cfg.apiMode === "url"
      ? t("A descrição fica neste caminho do app. O agente e o ZAP testam cada rota, mesmo as que nenhuma página chama.")
      : cfg.apiMode === "off"
        ? t("Sem a descrição da API: o agente acha as rotas lendo o código; o ZAP, pelas páginas.")
        : traits?.apiFile
          ? t("Achou {file}. O agente e o ZAP testam cada rota, mesmo as que nenhuma página chama.", { file: traits.apiFile })
          : t("Não achou openapi.json/yaml nem swagger.json/yaml na pasta. Se a API publica a descrição, escolha “De um endereço”.");

  const appCard = (
    <Card title={t("Onde está o app")} hint={t("O agente e o ZAP testam o app rodando neste computador.")} extra={projectSelect}>
      <div className="secv-traits">
        <Trait
          icon={<Globe size={15} />}
          title={t("Endereço do app")}
          hint={
            cfg.urlMode === "fixed"
              ? t("Sempre este endereço, mesmo que o Terminal suba outro. Só endereços deste computador (localhost).")
              : detectedUrl
                ? t("Agora: {url}, do servidor que subiu no Terminal.", { url: detectedUrl })
                : t("Do Terminal da sessão: o servidor que subir (ex.: localhost:5173).")
          }
        >
          <select value={cfg.urlMode} onChange={(e) => void saveProject({ urlMode: e.target.value as "terminal" | "fixed" })} aria-label={t("Endereço do app")}>
            <SelectValue />
            <option value="terminal">{t("Do Terminal")}</option>
            <option value="fixed">{t("Fixo")}</option>
          </select>
        </Trait>
        {cfg.urlMode === "fixed" && (
          <SavedInput className="mono secv-trait-input" value={cfg.url} onSave={(v) => void saveProject({ url: v })} placeholder="http://localhost:5173" spellCheck={false} aria-label={t("Endereço fixo do app")} />
        )}
        <Trait icon={<FileJson size={15} />} title={t("API")} hint={apiHint}>
          <select value={cfg.apiMode} onChange={(e) => void saveProject({ apiMode: e.target.value as ZapProjectSettings["apiMode"] })} aria-label={t("De onde vem a API")}>
            <SelectValue />
            <option value="file">{t("Do arquivo")}</option>
            <option value="url">{t("De um endereço")}</option>
            <option value="off">{t("Não usar")}</option>
          </select>
        </Trait>
        {cfg.apiMode === "url" && (
          <SavedInput className="mono secv-trait-input" value={cfg.apiUrl} onSave={(v) => void saveProject({ apiUrl: v })} placeholder="/swagger/v1/swagger.json" spellCheck={false} aria-label={t("Caminho da descrição da API")} />
        )}
      </div>
    </Card>
  );

  const userRow = (who: "A" | "B") => {
    const name = who === "A" ? cfg.username : cfg.usernameB;
    const has = who === "A" ? cfg.hasPassword : cfg.hasPasswordB;
    const test = loginTest[who];
    return (
      <div className="secv-user" key={who}>
        <strong>{t("Usuário {who}", { who })}</strong>
        <SavedInput className="mono" value={name} onSave={(v) => void saveProject(who === "A" ? { username: v } : { usernameB: v })} placeholder={who === "A" ? "ana.teste@exemplo.test" : "bruno.teste@exemplo.test"} spellCheck={false} autoComplete="off" aria-label={t("Login do Usuário {who}", { who })} />
        {has && !editPassword[who] ? (
          <span className="secv-secret secv-user-secret">
            <Lock size={12} aria-hidden />
            <span className="muted">{t("senha guardada")}</span>
            <button className="quiet" onClick={() => setEditPassword((p) => ({ ...p, [who]: true }))}>
              {t("Trocar")}
            </button>
          </span>
        ) : (
          <span className="secv-row">
            <input className="mono" type="password" value={password[who]} onChange={(e) => setPassword((p) => ({ ...p, [who]: e.target.value }))} onKeyDown={(e) => e.key === "Enter" && void savePassword(who)} autoComplete="new-password" aria-label={t("Senha do Usuário {who}", { who })} placeholder={t("senha")} />
            <button disabled={!password[who]} onClick={() => void savePassword(who)}>
              {t("Guardar")}
            </button>
          </span>
        )}
        <button disabled={!name || !has || !cfg.loginUrl || !cfg.checkUrl || !hasUrl || test === "testing"} onClick={() => void testLogin(who)} title={!hasUrl ? t("Suba o app no Terminal ou defina um endereço fixo.") : undefined}>
          {test === "testing" ? t("Entrando…") : t("Testar login")}
        </button>
        {test && test !== "testing" && <span className={`secv-effect secv-user-test ${test.ok ? "" : "warn"}`}>{test.ok ? <Check size={13} aria-hidden /> : null} {test.detail}</span>}
      </div>
    );
  };

  const usersCard = (
    <Card title={t("Usuários de teste")} hint={t("Dois usuários comuns, para testar se um vê ou muda o dado do outro (A01).")}>
      <Segmented
        value={cfg.loginMode}
        label={t("Como entrar no app")}
        options={[
          ["form", t("Usuário e senha")],
          ["header", t("Cabeçalho")],
          ["none", t("Sem login")],
        ]}
        onChange={(v) => void saveProject({ loginMode: v })}
      />
      {cfg.loginMode === "form" && (
        <>
          <div className="secv-grid2">
            <label className="field">
              <span className="secv-label">{t("Página de login")}</span>
              <SavedInput className="mono" value={cfg.loginUrl} onSave={(v) => void saveProject({ loginUrl: v })} placeholder="/login" spellCheck={false} />
            </label>
            <label className="field">
              <span className="secv-label">{t("Página só de quem entrou")}</span>
              <SavedInput className="mono" value={cfg.checkUrl} onSave={(v) => void saveProject({ checkUrl: v })} placeholder="/conta" spellCheck={false} />
            </label>
          </div>
          <div className="secv-users">
            {userRow("A")}
            {userRow("B")}
          </div>
          <span className="field-hint">{t("Use só contas de teste. As senhas ficam cifradas neste computador: o Malha entra no app e o agente recebe só a sessão. O ZAP usa o Usuário A.")}</span>
        </>
      )}
      {cfg.loginMode === "header" && (
        <>
          {cfg.auth && !editAuth ? (
            <div className="secv-row">
              <span className="secv-secret">
                <Lock size={12} aria-hidden />
                <code>
                  {cfg.auth.header}: {cfg.auth.hint}
                </code>
                <span className="muted">{t("cifrado")}</span>
              </span>
              <button onClick={() => setEditAuth(true)}>{t("Trocar")}</button>
              <button className="quiet" onClick={clearAuth}>
                {t("Remover")}
              </button>
            </div>
          ) : (
            <div className="secv-row">
              <input className="mono secv-header" value={authHeader} onChange={(e) => setAuthHeader(e.target.value)} placeholder="Authorization" spellCheck={false} aria-label={t("Nome do cabeçalho")} />
              <input
                className="mono"
                type="password"
                value={authValue}
                onChange={(e) => setAuthValue(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && authValue.trim() && void saveAuth()}
                placeholder="Bearer …"
                autoComplete="off"
                spellCheck={false}
                aria-label={t("Valor do cabeçalho")}
              />
              <button disabled={!authValue.trim() || !authHeader.trim()} onClick={() => void saveAuth()}>
                {t("Guardar")}
              </button>
              {editAuth && (
                <button className="quiet" onClick={() => setEditAuth(false)}>
                  {t("Cancelar")}
                </button>
              )}
            </div>
          )}
          <span className="field-hint">{t("Um token ou cookie de uma conta de teste, enviado em todo pedido (vale como Usuário A). Fica cifrado e só vai para o app em localhost, nunca para a IA.")}</span>
        </>
      )}
      {cfg.loginMode === "none" && <span className="field-hint">{t("Sem login, o agente e o ZAP testam só o que um visitante vê. Para testar se um usuário vê o dado do outro, configure dois usuários de teste.")}</span>}
    </Card>
  );

  const neverCard = (
    <Card title={t("Nunca atacar")} hint={t("Rotas que nenhuma ferramenta toca, nem o Tráfego. O agente ainda lê o código delas.")}>
      <PatternList value={cfg.neverAttack} onChange={(next) => void saveProject({ neverAttack: next })} valid={ZAP_PATH} placeholder={t("adicionar caminho…")} label={t("Adicionar caminho que nenhuma ferramenta ataca")} />
      <span className="field-hint">{t("Ex.: /logout, /api/pagamentos/**.")}</span>
    </Card>
  );

  const whenCard = (
    <Card title={t("Quando testar")}>
      <Segmented
        value={cfg.agentMode}
        label={t("Teste do agente")}
        options={[
          ["light", t("Leve · até 12 min")],
          ["full", t("Completo · até 45 min")],
        ]}
        onChange={(v) => void saveProject({ agentMode: v })}
      />
      <span className="field-hint">
        {cfg.agentMode === "light" ? t("Só lê: ferramentas que não atacam e pedidos GET. Bom depois de mudar rotas ou login.") : t("Com ataques (sqlmap, dalfox, schemathesis, ZAP ativo) e pedidos que mudam dados, cada um pedindo antes.")}
      </span>
      <span className="field-hint">{t("O teste roda pelo botão “Testar agora” aqui ou na aba Segurança da sessão. O Conferir sozinho (SonarQube + ZAP rápida) continua no Time.")}</span>
    </Card>
  );

  const advancedCard = (
    <Card
      title={t("Avançado · ZAP")}
      hint={t("As opções que ficavam na aba ZAP.")}
      extra={
        <button className="quiet" aria-expanded={advanced} onClick={() => setAdvanced((v) => !v)}>
          {advanced ? t("Fechar") : t("Abrir")}
        </button>
      }
    >
      {advanced && (
        <>
          <div className="field">
            <span className="secv-label">{t("Profundidade (vale para todos os projetos)")}</span>
            <Segmented
              value={zap.depth}
              label={t("Profundidade")}
              options={[
                ["quick", t("Rápida · uns 2 min")],
                ["complete", t("Completa · até 15 min")],
              ]}
              onChange={(v) => void act(() => useSettings.getState().update({ zapDepth: v }))}
            />
          </div>
          <Trait
            icon={<Code2 size={15} />}
            title={t("Páginas feitas em JavaScript")}
            hint={traits?.js ? t("Achou {what} no package.json: o ZAP abre um Firefox e clica pelo app.", { what: traits.js }) : t("Ligue se as páginas forem desenhadas pelo JavaScript.")}
          >
            <select value={cfg.js} onChange={(e) => void saveProject({ js: e.target.value as ZapProjectSettings["js"] })} aria-label={t("Páginas feitas em JavaScript")}>
              <SelectValue />
              <option value="auto">{traits?.js ? t("Automático · ligado") : t("Automático · desligado")}</option>
              <option value="on">{t("Sempre")}</option>
              <option value="off">{t("Nunca")}</option>
            </select>
          </Trait>
          <Toggle label={t("Mostrar alertas informativos")} hint={t("Os de risco “Info” costumam ser ruído.")} checked={zap.showInfo} onChange={(v) => void act(() => useSettings.getState().update({ zapShowInfo: v }))} />
          <div className="field">
            <span className="secv-label">{t("Alertas ignorados")}</span>
            {cfg.ignored.length === 0 ? (
              <span className="field-hint">{t("Nenhum. Na aba Segurança da sessão, “Ignorar” tira um alerta do ZAP da lista deste projeto.")}</span>
            ) : (
              <div className="secv-rows">
                {cfg.ignored.map((i) => (
                  <div key={i.id} className="secv-ignored">
                    <code className="muted">{i.id.split(":")[1]}</code>
                    <span className="secv-ignored-title">{i.title || i.id}</span>
                    <button className="quiet" onClick={() => void saveProject({ unignore: i.id })}>
                      <RotateCcw size={12} aria-hidden /> {t("Voltar a mostrar")}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </Card>
  );

  const note = startError
    ? startError
    : live
      ? live.status === "waiting"
        ? t("Teste rodando: esperando você na aba Segurança da sessão.")
        : t("Teste rodando · {n} de 10 itens", { n: live.items.filter((i) => ["sem_achado", "achado", "decidir", "pulado"].includes(i.state)).length })
      : !ready
        ? t("Prepare as ferramentas em Agente de segurança para testar.")
        : !hasUrl
          ? t("Suba o app no Terminal ou defina um endereço fixo para testar.")
          : tests?.[0]
            ? t("Último teste: {n} achados · {when}", { n: tests[0].findings.length, when: when(tests[0].endedAt ?? tests[0].startedAt) })
            : null;

  return (
    <Page
      title={project.name}
      sub={t("Um lugar só: vale para o agente de segurança, para o ZAP do Conferir sozinho e para a aba Tráfego.")}
      status={null}
      actions={
        live ? (
          <button onClick={() => projectId && void useSecAgent.getState().cancel(projectId)}>
            <Square size={11} aria-hidden /> {t("Parar o teste")}
          </button>
        ) : (
          <button disabled={!hasUrl || !ready} onClick={start}>
            <Play size={11} aria-hidden /> {t("Testar agora")}
          </button>
        )
      }
      note={note}
      left={
        <>
          {live?.ask && projectId && <AskBox projectId={projectId} ask={live.ask} />}
          {appCard}
          {usersCard}
        </>
      }
      right={
        <>
          {neverCard}
          {whenCard}
          {advancedCard}
        </>
      }
    />
  );
}

/** Um dos três: o que precisa, o que acha e o que não acha. */
function HowCard({ icon, title, what, needs, finds, misses }: { icon: ReactNode; title: string; what: string; needs: string; finds: string; misses: string }) {
  return (
    <section className="secv-card secv-how-card">
      <div className="secv-how-title">
        <span className="secv-glyph" aria-hidden>
          {icon}
        </span>
        <span>
          <strong>{title}</strong>
          <span className="muted">{what}</span>
        </span>
      </div>
      <dl className="secv-how-dl">
        <dt>{t("Precisa")}</dt>
        <dd>{needs}</dd>
        <dt>{t("Acha")}</dt>
        <dd>{finds}</dd>
        <dt>{t("Não acha")}</dt>
        <dd>{misses}</dd>
      </dl>
    </section>
  );
}

/** O caminho de um pedido quando o time confere sozinho: a mudança, as conferências e a volta de correção. */
function HowFlow() {
  const steps = [t("Você pede"), t("Claude muda"), t("SonarQube + ZAP rápida"), t("Revisor"), t("Resposta")];
  const w = 150;
  const gap = 30;
  const x = (k: number) => 8 + k * (w + gap);
  const total = x(steps.length - 1) + w + 8;
  return (
    <figure className="secv-how-flow">
      <svg viewBox={`0 0 ${total} 112`} role="img" aria-label={t("Você pede, o Claude muda, o SonarQube e o ZAP conferem, o Revisor confere e vem a resposta. Se a conferência achar algo novo, quem fez corrige, até 2 voltas.")}>
        <defs>
          <marker id="how-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M0 0 L8 4 L0 8 z" fill="currentColor" />
          </marker>
        </defs>
        {steps.map((s, k) => (
          <g key={k} className={k === 2 ? "check" : undefined}>
            <rect x={x(k)} y={16} width={w} height={38} rx={7} />
            <text x={x(k) + w / 2} y={39} textAnchor="middle">
              {s}
            </text>
            {k < steps.length - 1 && <line x1={x(k) + w + 3} y1={35} x2={x(k + 1) - 4} y2={35} markerEnd="url(#how-arrow)" />}
          </g>
        ))}
        <path className="loop" d={`M ${x(2) + w / 2} 54 V 86 H ${x(1) + w / 2} V 58`} markerEnd="url(#how-arrow)" />
        <text className="loop-text" x={(x(1) + x(2) + w) / 2} y={102} textAnchor="middle">
          {t("achou algo novo: quem fez corrige (até 2 voltas)")}
        </text>
      </svg>
      <figcaption className="field-hint">{t("Só quando “Conferir sozinho depois de mudar” está ligado no Time do projeto. Sem isso, nada roda sozinho: você clica em Conferir na aba Segurança da sessão.")}</figcaption>
    </figure>
  );
}

/** Segurança › Como funciona: o SonarQube, o ZAP e o Tráfego em poucas linhas, quando cada um roda e onde fica. */
function HowPane() {
  const where: [string, string][] = [
    [t("Conectar o SonarQube e preparar as ferramentas"), t("aqui, em Ferramentas (uma vez só)")],
    [t("Endereço do app, usuários de teste, “Nunca atacar”"), t("aqui, em Por projeto")],
    [t("Testar o app e ver os achados"), t("na sessão › aba Segurança")],
    [t("Conferir sozinho depois de mudar"), t("na janela do projeto › Time")],
    [t("Gravar, reenviar e fuzz"), t("na sessão › aba Tráfego")],
  ];
  return (
    <div className="secv-scroll">
      <div className="secv-page">
        <header className="secv-head">
          <div className="secv-title">
            <h1>{t("Como funciona")}</h1>
            <span className="muted">{t("Três jeitos de achar falhas, que se completam. Tudo roda neste computador.")}</span>
          </div>
        </header>
        <div className="secv-how-grid">
          <HowCard
            icon={<Code2 size={14} />}
            title="SonarQube"
            what={t("lê o código, sem rodar o app")}
            needs={t("Um servidor SonarQube neste computador (o Malha sobe um no Docker) ou o da sua empresa.")}
            finds={t("Bugs, código frágil, senhas esquecidas no código e pontos de segurança para revisar.")}
            misses={t("O que só aparece com o app rodando: cabeçalhos, cookies, login, regras de negócio.")}
          />
          <HowCard
            icon={<Bug size={14} />}
            title={t("Agente de segurança")}
            what={t("testa o app rodando, como um invasor, item por item do OWASP Top 10")}
            needs={t("O Docker e o app rodando neste computador (localhost). Por projeto: dois usuários de teste e o “Nunca atacar”.")}
            finds={t("Falhas de permissão (ver o dado de outra pessoa), injeção, XSS, configuração, pacotes com falha conhecida, erros 500. Só reporta com prova.")}
            misses={t("O que depende de decisão do negócio: ele aponta e você decide.")}
          />
          <HowCard
            icon={<Activity size={14} />}
            title={t("Tráfego")}
            what={t("você navega e a IA sugere ataques")}
            needs={t("Usar o app pelo Navegador da sessão: o Malha grava cada pedido, com os segredos escondidos.")}
            finds={t("Falhas de regra de negócio e de permissão: trocar um id, tirar o token, repetir uma compra.")}
            misses={t("O que você não abriu: ele só testa os pedidos que passaram pelo Navegador.")}
          />
        </div>
        <section className="secv-card">
          <div className="secv-card-head">
            <span className="secv-card-title">
              <strong>{t("Quando roda")}</strong>
            </span>
          </div>
          <HowFlow />
        </section>
        <section className="secv-card">
          <div className="secv-card-head">
            <span className="secv-card-title">
              <strong>{t("Onde fica cada coisa")}</strong>
            </span>
          </div>
          <dl className="secv-how-where">
            {where.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </div>
  );
}

function Page({ title, sub, status, actions, note, left, right }: { title: string; sub: string; status: ReactNode; actions?: ReactNode; note?: string | null; left: ReactNode; right: ReactNode }) {
  return (
    <div className="secv-scroll">
      <div className="secv-page">
        <header className="secv-head">
          <div className="secv-title">
            <h1>{title}</h1>
            <span className="muted">{sub}</span>
          </div>
          <div className="secv-actions">
            {status}
            {actions}
          </div>
        </header>
        {note && <p className="field-hint secv-note">{note}</p>}
        <div className="secv-cols">
          <div className="secv-col">{left}</div>
          <div className="secv-col secv-side">{right}</div>
        </div>
      </div>
    </div>
  );
}

export function SecurityView() {
  const pane = useUi((s) => s.securityPane);
  const chosen = useUi((s) => s.securityProjectId);
  const settings = useSettings((s) => s.settings);
  const projects = useProjects((s) => s.list);
  const currentId = useProjects((s) => s.currentId);
  const tools = useSecAgent((s) => s.tools);
  const prepBusy = useSecAgent((s) => s.prep.busy);
  useEffect(() => {
    if (!useSettings.getState().settings) void useSettings.getState().load();
    void useSecAgent.getState().loadTools();
  }, []);
  // Docker parado: confere de novo de tempos em tempos (a pessoa pode abrir o Docker Desktop com a tela aberta).
  const dockerDown = tools?.docker === "stopped";
  useEffect(() => {
    if (!dockerDown) return;
    const id = setInterval(() => void useSecAgent.getState().loadTools(), 5000);
    return () => clearInterval(id);
  }, [dockerDown]);
  const projectPaneId = (chosen && projects.some((p) => p.id === chosen) ? chosen : null) ?? currentId ?? projects[0]?.id ?? null;
  const ready = !!tools?.zap && !!tools.tools;

  const sonarSub = !settings ? "" : settings.sonar.hasToken ? t("conectado · {host}", { host: settings.sonar.url.replace(/^https?:\/\//, "") }) : t("não conectado");
  const agentSub =
    tools === null ? "" : tools.docker === "missing" ? t("sem Docker") : tools.docker === "stopped" ? t("Docker parado") : prepBusy ? t("preparando…") : ready ? t("pronto · 10 ferramentas") : t("ferramentas não preparadas");
  const projectSub = (id: string) => {
    const p = settings?.zap.projects[id];
    if (!p) return t("padrão");
    const users = p.loginMode === "form" ? [p.username && p.hasPassword, p.usernameB && p.hasPasswordB].filter(Boolean).length : p.loginMode === "header" && p.auth ? 1 : 0;
    const bits = [
      p.urlMode === "fixed" ? t("endereço fixo") : "",
      users === 1 ? t("1 usuário de teste") : users ? t("{n} usuários de teste", { n: users }) : "",
      p.neverAttack.length ? t("{n} rotas protegidas", { n: p.neverAttack.length }) : "",
    ].filter(Boolean);
    return bits.length ? bits.join(" · ") : t("padrão");
  };
  const shown = pane === "agent" || pane === "project" || pane === "how" ? pane : "sonar";

  return (
    <main className="agents secv" aria-label={t("Segurança")}>
      <aside className="agents-list">
        <button className={`agent-item${shown === "how" ? " on" : ""}`} onClick={() => useUi.getState().openSecurity("how")}>
          <span className="secv-glyph" aria-hidden>
            <BookOpen size={14} />
          </span>
          <span className="agent-item-text">
            <strong>{t("Como funciona")}</strong>
            <span className="muted">{t("SonarQube, agente e Tráfego")}</span>
          </span>
        </button>
        <span className="team-label">{t("Ferramentas")}</span>
        <button className={`agent-item${shown === "sonar" ? " on" : ""}`} onClick={() => useUi.getState().openSecurity("sonar")}>
          <span className="secv-glyph" aria-hidden>
            <Code2 size={14} />
          </span>
          <span className="agent-item-text">
            <strong>SonarQube</strong>
            <span className="muted">{sonarSub}</span>
          </span>
          <span className={`secv-dot ${settings?.sonar.hasToken ? "ok" : "off"}`} aria-hidden />
        </button>
        <button className={`agent-item${shown === "agent" ? " on" : ""}`} onClick={() => useUi.getState().openSecurity("agent")}>
          <span className="secv-glyph" aria-hidden>
            <Bug size={14} />
          </span>
          <span className="agent-item-text">
            <strong>{t("Agente de segurança")}</strong>
            <span className="muted">{agentSub}</span>
          </span>
          <span className={`secv-dot ${ready ? "ok" : tools?.docker === "running" ? "off" : "warn"}`} aria-hidden />
        </button>
        {projects.length > 0 && <span className="team-label secv-group">{t("Por projeto")}</span>}
        {projects.map((p) => (
          <button key={p.id} className={`agent-item${shown === "project" && projectPaneId === p.id ? " on" : ""}`} onClick={() => useUi.getState().openSecurity("project", p.id)}>
            <span className="secv-glyph" aria-hidden>
              <FolderGit2 size={14} />
            </span>
            <span className="agent-item-text">
              <strong>{p.name}</strong>
              <span className="muted">{projectSub(p.id)}</span>
            </span>
          </button>
        ))}
        <span className="spacer" />
        <p className="muted secv-foot">{t("Tudo roda neste computador. Senhas e tokens ficam cifrados aqui e nunca vão para a IA.")}</p>
      </aside>
      <section className="agents-main">{shown === "agent" ? <AgentPane /> : shown === "project" ? <ProjectPane /> : shown === "how" ? <HowPane /> : <SonarPane />}</section>
    </main>
  );
}
