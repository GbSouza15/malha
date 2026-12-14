import { Activity, BookOpen, Box, Check, Code2, ExternalLink, FileJson, FolderGit2, FolderPlus, Globe, Lock, Play, Radar, RotateCcw, Square, X } from "lucide-react";
import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import type { SonarCheckResult, SonarDockerState, SonarProjectRow, ZapDetected, ZapImageState, ZapProjectSettings } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { t } from "../lib/i18n";
import { useAgents } from "../state/agents";
import { useConsole } from "../state/console";
import { useProjects } from "../state/projects";
import { useSecurity } from "../state/security";
import { useSettings } from "../state/settings";
import { useUi } from "../state/ui";
import { AgentAvatar } from "./AgentAvatar";
import { Segmented, Toggle } from "./controls";
import { addProject } from "./Sessions";

// A tela Segurança: onde se configura o SonarQube (o código) e o ZAP (o app rodando). A aba Segurança de cada sessão
// usa o que fica aqui. À esquerda, as duas ferramentas e os projetos (cada um com o seu ZAP).

const SONAR_EXCLUSION = /^[\w\-./*?]{1,200}$/;
const ZAP_PATH = /^\/[\w\-./*~%]{0,199}$/;
const LOCAL_URL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?(\/\S*)?$/i;
const ZAP_PAGE = /^\/[\w\-./~%?=&]{0,199}$/;
const EMPTY_ZAP: ZapProjectSettings = { urlMode: "terminal", url: "", neverAttack: [], ignored: [], auth: null, js: "auto", apiMode: "file", apiUrl: "", loginMode: "none", loginUrl: "", checkUrl: "", username: "", hasPassword: false };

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

function ZapPane({ image, setImage }: { image: ZapImageState | null; setImage(s: ZapImageState | null): void }) {
  const zap = useSettings((s) => s.settings?.zap);
  const projects = useProjects((s) => s.list);
  const currentId = useProjects((s) => s.currentId);
  const chosen = useUi((s) => s.securityProjectId);
  const projectId = (chosen && projects.some((p) => p.id === chosen) ? chosen : null) ?? currentId ?? projects[0]?.id ?? null;
  const project = projects.find((p) => p.id === projectId) ?? null;
  const cfg = (projectId && zap?.projects[projectId]) || EMPTY_ZAP;
  const detectedUrl = useConsole((s) => Object.values(s.procs).filter((p) => p.projectId === projectId && p.kind === "app" && p.url).at(-1)?.url ?? "");
  const running = useSecurity((s) => (projectId ? s.busy[projectId] : undefined));
  const line = useSecurity((s) => (projectId ? s.line[projectId] : undefined));
  const result = useSecurity((s) => (projectId ? s.app[projectId] : undefined));
  const error = useSecurity((s) => (projectId ? s.error[projectId]?.app : undefined));
  const imageLine = useSecurity((s) => s.line["zap-image"]);
  const [authHeader, setAuthHeader] = useState(cfg.auth?.header ?? "Authorization");
  const [authValue, setAuthValue] = useState("");
  const [editAuth, setEditAuth] = useState(false);
  const [password, setPassword] = useState("");
  const [editPassword, setEditPassword] = useState(false);
  const [loginTest, setLoginTest] = useState<{ ok: boolean; detail: string } | "testing" | null>(null);
  const [traits, setTraits] = useState<ZapDetected | null>(null);
  const [imageBusy, setImageBusy] = useState<"pull" | "remove" | null>(null);
  useEffect(() => (setAuthHeader(cfg.auth?.header ?? "Authorization"), setAuthValue(""), setEditAuth(false)), [projectId, cfg.auth?.header]);
  useEffect(() => (setPassword(""), setEditPassword(false), setLoginTest(null)), [projectId]);
  useEffect(() => {
    setTraits(null);
    if (projectId) void bridge.security.zapDetect(projectId).then(setTraits, () => setTraits({ js: null, apiFile: null }));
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
  const savePassword = async () => {
    if (!projectId || !password) return;
    const ok = await act(async () => useSettings.setState({ settings: await bridge.settings.setZapPassword(projectId, password) }));
    if (ok) (setPassword(""), setEditPassword(false), setLoginTest(null));
  };
  const imageAction = async (action: "pull" | "remove") => {
    const ok = window.confirm(
      action === "pull"
        ? t("Baixar a versão nova do ZAP agora? A imagem tem cerca de 3,5 GB.")
        : t("Apagar a imagem do ZAP deste computador? Libera cerca de 3,5 GB; a próxima conferência baixa de novo."),
    );
    if (!ok) return;
    setImageBusy(action);
    await act(async () => setImage(await (action === "pull" ? bridge.security.zapImagePull() : bridge.security.zapImageRemove())));
    setImageBusy(null);
  };

  const url = (cfg.urlMode === "fixed" ? cfg.url : detectedUrl).trim();
  const canRun = !!projectId && LOCAL_URL.test(url) && !running;
  const check = () => projectId && canRun && void useSecurity.getState().scanApp(projectId, url, false);
  const formReady = cfg.loginUrl && cfg.checkUrl && cfg.username && cfg.hasPassword;
  const testLogin = async () => {
    if (!projectId || !canRun) return;
    setLoginTest("testing");
    try {
      setLoginTest(await bridge.security.zapTestLogin(projectId, url));
    } catch (err) {
      setLoginTest({ ok: false, detail: errorText(err) });
    }
  };

  const status =
    image === null ? (
      <span className="secv-pill">{t("Conferindo…")}</span>
    ) : image.docker === "missing" ? (
      <span className="secv-pill">
        <span className="secv-dot warn" aria-hidden />
        {t("Sem Docker")}
      </span>
    ) : image.docker === "stopped" ? (
      <span className="secv-pill">
        <span className="secv-dot warn" aria-hidden />
        {t("Docker parado")}
      </span>
    ) : (
      <span className="secv-pill">
        <span className={`secv-dot ${image.image ? "ok" : "off"}`} aria-hidden />
        {image.image ? t("Pronto") : t("Imagem não baixada")}
      </span>
    );

  const projectSelect = projects.length > 0 && (
    <select value={projectId ?? ""} onChange={(e) => useUi.getState().openSecurity("zap", e.target.value)} aria-label={t("Projeto")}>
      {projects.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  );

  const jsHint = traits?.js
    ? t("Achou {what} no package.json. O ZAP abre um Firefox dentro do Docker e clica pelo app, como uma pessoa.", { what: traits.js })
    : t("Não achou React, Vue ou parecido no package.json. Ligue se as páginas forem desenhadas pelo JavaScript.");
  const apiHint =
    cfg.apiMode === "url"
      ? t("O ZAP lê a descrição neste caminho do app e testa cada rota, mesmo as que nenhuma página chama.")
      : cfg.apiMode === "off"
        ? t("A API não entra na conferência (só o que as páginas chamarem).")
        : traits?.apiFile
          ? t("Achou {file}. O ZAP testa cada rota, mesmo as que nenhuma página chama.", { file: traits.apiFile })
          : t("Não achou openapi.json/yaml nem swagger.json/yaml na pasta. Se a API publica a descrição, escolha “De um endereço”.");

  const appCard = (
    <Card title={project ? t("O que o app tem · {name}", { name: project.name }) : t("O que o app tem")} hint={t("O Malha olha a pasta do projeto e liga o que precisa. Você pode mudar.")} extra={projectSelect}>
      {!project ? (
        projects.length === 0 ? (
          <div className="secv-empty">
            <p className="muted">{t("O ZAP é configurado por projeto, e o Malha ainda não tem nenhum. Adicione a pasta do seu app: o Malha olha o que ele usa e liga o que precisa.")}</p>
            <button className="btn" onClick={() => void addProject()}>
              <FolderPlus size={14} aria-hidden /> {t("Adicionar projeto")}
            </button>
          </div>
        ) : (
          <p className="muted">{t("Abra um projeto para configurar o ZAP dele.")}</p>
        )
      ) : (
        <div className="secv-traits">
          <Trait icon={<Code2 size={15} />} title={t("Páginas feitas em JavaScript")} hint={jsHint}>
            <select value={cfg.js} onChange={(e) => void saveProject({ js: e.target.value as ZapProjectSettings["js"] })} aria-label={t("Páginas feitas em JavaScript")}>
              <option value="auto">{traits?.js ? t("Automático · ligado") : t("Automático · desligado")}</option>
              <option value="on">{t("Sempre")}</option>
              <option value="off">{t("Nunca")}</option>
            </select>
          </Trait>
          <Trait icon={<FileJson size={15} />} title={t("API")} hint={apiHint}>
            <select value={cfg.apiMode} onChange={(e) => void saveProject({ apiMode: e.target.value as ZapProjectSettings["apiMode"] })} aria-label={t("De onde vem a API")}>
              <option value="file">{t("Do arquivo")}</option>
              <option value="url">{t("De um endereço")}</option>
              <option value="off">{t("Não testar")}</option>
            </select>
          </Trait>
          {cfg.apiMode === "url" && (
            <SavedInput className="mono secv-trait-input" value={cfg.apiUrl} onSave={(v) => void saveProject({ apiUrl: v })} placeholder="/v3/api-docs" spellCheck={false} aria-label={t("Caminho da descrição da API")} />
          )}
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
              <option value="terminal">{t("Do Terminal")}</option>
              <option value="fixed">{t("Fixo")}</option>
            </select>
          </Trait>
          {cfg.urlMode === "fixed" && (
            <SavedInput className="mono secv-trait-input" value={cfg.url} onSave={(v) => void saveProject({ url: v })} placeholder="http://localhost:5173" spellCheck={false} aria-label={t("Endereço fixo do app")} />
          )}
        </div>
      )}
    </Card>
  );

  const loginCard = project && (
    <Card title={t("Login")} hint={t("Para conferir também o que só aparece para quem entrou.")}>
      <Segmented
        value={cfg.loginMode}
        label={t("Como o ZAP entra")}
        options={[
          ["none", t("Nenhum")],
          ["form", t("Usuário e senha")],
          ["header", t("Cabeçalho")],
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
              <span className="field-hint">{t("Serve para saber se ainda está logado.")}</span>
            </label>
            <label className="field">
              <span className="secv-label">{t("Usuário de teste")}</span>
              <SavedInput className="mono" value={cfg.username} onSave={(v) => void saveProject({ username: v })} placeholder="teste@exemplo.dev" spellCheck={false} autoComplete="off" />
            </label>
            <div className="field">
              <span className="secv-label">{t("Senha")}</span>
              {cfg.hasPassword && !editPassword ? (
                <div className="secv-row">
                  <span className="secv-secret">
                    <Lock size={12} aria-hidden />
                    <code>••••••••</code>
                    <span className="muted">{t("cifrada")}</span>
                  </span>
                  <button onClick={() => setEditPassword(true)}>{t("Trocar")}</button>
                </div>
              ) : (
                <div className="secv-row">
                  <input className="mono" type="password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void savePassword()} autoComplete="new-password" aria-label={t("Senha")} />
                  <button disabled={!password} onClick={() => void savePassword()}>
                    {t("Guardar")}
                  </button>
                </div>
              )}
            </div>
          </div>
          <div className="secv-row secv-test">
            <button disabled={!formReady || !canRun || loginTest === "testing"} onClick={() => void testLogin()} title={!canRun ? t("Suba o app no Terminal ou defina um endereço fixo.") : undefined}>
              {loginTest === "testing" ? t("Testando…") : t("Testar login")}
            </button>
            {loginTest && loginTest !== "testing" && (
              <span className={`secv-effect ${loginTest.ok ? "" : "warn"}`}>
                {loginTest.ok ? <Check size={13} aria-hidden /> : null} {loginTest.detail}
              </span>
            )}
            {loginTest === "testing" && line && <span className="field-hint mono secv-log">{line}</span>}
          </div>
          <span className="field-hint">{t("Use uma conta de teste. A senha fica cifrada neste computador e só vai para o ZAP; os agentes nunca veem.")}</span>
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
          <span className="field-hint">{t("Um token ou cookie de uma conta de teste, enviado em todo pedido. Fica cifrado e só vai para o app em localhost, nunca para os agentes. Se ele vencer, troque aqui.")}</span>
        </>
      )}
      {cfg.loginMode === "none" && <span className="field-hint">{t("O ZAP confere só o que um visitante sem conta vê.")}</span>}
    </Card>
  );

  const ignored = project && (
    <Card title={t("Alertas ignorados · {name}", { name: project.name })} hint={t("Marcados como “não é problema aqui” na aba Segurança.")}>
      {cfg.ignored.length === 0 ? (
        <p className="muted">{t("Nenhum. Na aba Segurança da sessão, “Ignorar” tira um alerta do ZAP da lista deste projeto.")}</p>
      ) : (
        <div className="secv-rows">
          {cfg.ignored.map((i) => (
            <div key={i.id} className="secv-ignored">
              <code className="muted">{i.id.split(":")[1]}</code>
              <span className="secv-ignored-title">{i.title || i.id}</span>
              <span className="muted">{i.at ? new Date(i.at).toLocaleDateString([], { day: "2-digit", month: "2-digit" }) : ""}</span>
              <button className="quiet" onClick={() => void saveProject({ unignore: i.id })}>
                <RotateCcw size={12} aria-hidden /> {t("Voltar a mostrar")}
              </button>
            </div>
          ))}
        </div>
      )}
      <span className="field-hint">{t("Ignorado aqui some da lista e do que vai para os agentes. Não muda nada no app.")}</span>
    </Card>
  );

  const depth = (
    <Card title={t("Profundidade")} hint={t("Quanto o ZAP explora antes de parar. Vale para todos os projetos.")}>
      <Segmented
        value={zap.depth}
        label={t("Profundidade")}
        options={[
          ["quick", t("Rápida")],
          ["complete", t("Completa")],
        ]}
        onChange={(v) => void act(() => useSettings.getState().update({ zapDepth: v }))}
      />
      <div className="secv-depths">
        <span className={zap.depth === "quick" ? "on" : undefined}>
          <strong>{t("Rápida · uns 2 min")}</strong>
          <span className="field-hint">{t("Boa para conferir depois de cada mudança.")}</span>
        </span>
        <span className={zap.depth === "complete" ? "on" : undefined}>
          <strong>{t("Completa · até 15 min")}</strong>
          <span className="field-hint">{t("Percorre o app inteiro, com JavaScript, API e login. Para antes se acabar de explorar.")}</span>
        </span>
      </div>
    </Card>
  );

  const attacks = (
    <Card title={t("Ataques")} hint={t("A varredura ativa manda ataques de verdade (injeção, XSS…).")}>
      <p className="secv-lock">
        <Lock size={13} aria-hidden />
        {t("Sempre pede confirmação, a cada vez. Isso não dá para desligar.")}
      </p>
      {project && (
        <div className="field">
          <span className="secv-label">{t("Nunca atacar · {name}", { name: project.name })}</span>
          <PatternList value={cfg.neverAttack} onChange={(next) => void saveProject({ neverAttack: next })} valid={ZAP_PATH} placeholder={t("adicionar caminho…")} label={t("Adicionar caminho que o ZAP não ataca")} />
          <span className="field-hint">{t("Fora da conferência, dos ataques e dos testes da aba Tráfego. Ex.: /logout, /api/pagamentos/**.")}</span>
        </div>
      )}
      <Toggle
        label={t("Mostrar alertas informativos")}
        hint={t("Os de risco “Info” costumam ser ruído. Desligado, ficam fora da lista e do que vai para os agentes.")}
        checked={zap.showInfo}
        onChange={(v) => void act(() => useSettings.getState().update({ zapShowInfo: v }))}
      />
    </Card>
  );

  const engine = (
    <Card title={t("Onde roda")} hint={t("O ZAP roda no Docker, isolado do seu computador.")}>
      <div className="secv-box">
        <Box size={15} aria-hidden className="secv-box-icon" />
        <span className="secv-box-text">
          <strong className="mono">zaproxy/zap-stable</strong>
          <span className="muted">
            {image === null
              ? t("Conferindo o Docker…")
              : image.docker === "missing"
                ? t("O Docker não está instalado: instale o Docker Desktop.")
                : image.docker === "stopped"
                  ? t("O Docker está parado: abra o Docker Desktop.")
                  : image.image
                    ? t("baixada em {date} · {size}", { date: new Date(image.image.created).toLocaleDateString([], { day: "2-digit", month: "2-digit" }), size: gb(image.image.sizeBytes) })
                    : t("ainda não baixada: a primeira conferência baixa (cerca de 3,5 GB)")}
          </span>
        </span>
      </div>
      {image?.docker === "running" && (
        <div className="secv-row">
          <button disabled={!!imageBusy} onClick={() => void imageAction("pull")}>
            {image.image ? t("Procurar versão nova") : t("Baixar agora")}
          </button>
          {image.image && (
            <button className="quiet" disabled={!!imageBusy} onClick={() => void imageAction("remove")}>
              {t("Apagar imagem")}
            </button>
          )}
        </div>
      )}
      {imageBusy && imageLine && <span className="field-hint mono secv-log">{imageLine}</span>}
      <span className="field-hint">{t("Só confere endereços deste computador (localhost). Varrer o site de outra pessoa sem autorização é ataque.")}</span>
    </Card>
  );

  const last =
    running === "app"
      ? (line ?? t("conferindo…"))
      : error
        ? error
        : result
          ? t("Última: {n} achados em {url}", { n: result.findings.length, url: result.url }) + (result.hidden ? ` · ${t("{n} fora da lista", { n: result.hidden })}` : "")
          : null;

  return (
    <Page
      title="ZAP"
      sub={t("Olha o app rodando, como um atacante faria. Só no seu computador.")}
      status={status}
      actions={
        running === "app" ? (
          <button onClick={() => projectId && void useSecurity.getState().cancel(projectId)}>
            <Square size={11} aria-hidden /> {t("Parar")}
          </button>
        ) : (
          <button disabled={!canRun} onClick={check} title={canRun ? t("Conferência em {url}", { url }) : t("Suba o app no Terminal ou defina um endereço fixo.")}>
            <Play size={11} aria-hidden /> {t("Conferir o app agora")}
          </button>
        )
      }
      note={last}
      left={
        <>
          {appCard}
          {loginCard}
          {ignored}
        </>
      }
      right={
        <>
          {depth}
          {attacks}
          {engine}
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
    [t("Conectar o SonarQube e baixar o ZAP"), t("aqui, em Ferramentas (uma vez só)")],
    [t("Endereço do app, login de teste, “Nunca atacar”"), t("aqui, em Por projeto")],
    [t("Conferir agora e ver os achados"), t("na sessão › aba Segurança")],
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
            icon={<Radar size={14} />}
            title="ZAP"
            what={t("ataca o app rodando, como um invasor")}
            needs={t("O Docker e o app rodando neste computador (localhost). O Malha cria o container a cada conferência e apaga no fim.")}
            finds={t("Cabeçalhos e cookies inseguros, dados vazando, injeção de SQL e XSS (na varredura ativa, que sempre pede confirmação).")}
            misses={t("Bibliotecas com falhas conhecidas e erros de regra de negócio, como ver o pedido de outra pessoa.")}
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
  const [image, setImage] = useState<ZapImageState | null>(null);
  useEffect(() => {
    if (!useSettings.getState().settings) void useSettings.getState().load();
    void bridge.security
      .zapImage()
      .then(setImage)
      .catch(() => setImage({ docker: "missing", image: null }));
  }, []);
  // Docker parado: confere de novo de tempos em tempos (a pessoa pode abrir o Docker Desktop com a tela aberta).
  const imageDown = image?.docker === "stopped";
  useEffect(() => {
    if (!imageDown) return;
    const id = setInterval(() => void bridge.security.zapImage().then(setImage).catch(() => undefined), 5000);
    return () => clearInterval(id);
  }, [imageDown]);
  const zapProjectId = (chosen && projects.some((p) => p.id === chosen) ? chosen : null) ?? currentId ?? projects[0]?.id ?? null;

  const sonarSub = !settings ? "" : settings.sonar.hasToken ? t("conectado · {host}", { host: settings.sonar.url.replace(/^https?:\/\//, "") }) : t("não conectado");
  const zapSub =
    image === null ? "" : image.docker === "missing" ? t("sem Docker") : image.docker === "stopped" ? t("Docker parado") : image.image ? t("pronto · imagem baixada") : t("imagem não baixada");
  const projectSub = (id: string) => {
    const p = settings?.zap.projects[id];
    if (!p) return t("padrão");
    const bits = [
      p.urlMode === "fixed" ? t("endereço fixo") : "",
      p.ignored.length ? (p.ignored.length === 1 ? t("1 alerta ignorado") : t("{n} alertas ignorados", { n: p.ignored.length })) : "",
      (p.loginMode === "form" && p.username && p.hasPassword) || (p.loginMode === "header" && p.auth) ? t("com login") : "",
      p.neverAttack.length ? t("{n} caminhos fora", { n: p.neverAttack.length }) : "",
    ].filter(Boolean);
    return bits.length ? bits.join(" · ") : t("padrão");
  };

  return (
    <main className="agents secv" aria-label={t("Segurança")}>
      <aside className="agents-list">
        <button className={`agent-item${pane === "how" ? " on" : ""}`} onClick={() => useUi.getState().openSecurity("how")}>
          <span className="secv-glyph" aria-hidden>
            <BookOpen size={14} />
          </span>
          <span className="agent-item-text">
            <strong>{t("Como funciona")}</strong>
            <span className="muted">{t("o que cada um faz e quando roda")}</span>
          </span>
        </button>
        <span className="team-label">{t("Ferramentas")}</span>
        <button className={`agent-item${pane === "sonar" ? " on" : ""}`} onClick={() => useUi.getState().openSecurity("sonar")}>
          <span className="secv-glyph" aria-hidden>
            <Code2 size={14} />
          </span>
          <span className="agent-item-text">
            <strong>SonarQube</strong>
            <span className="muted">{sonarSub}</span>
          </span>
          <span className={`secv-dot ${settings?.sonar.hasToken ? "ok" : "off"}`} aria-hidden />
        </button>
        <button className={`agent-item${pane === "zap" && !chosen ? " on" : pane === "zap" ? " half" : ""}`} onClick={() => useUi.getState().openSecurity("zap", null)}>
          <span className="secv-glyph" aria-hidden>
            <Radar size={14} />
          </span>
          <span className="agent-item-text">
            <strong>ZAP</strong>
            <span className="muted">{zapSub}</span>
          </span>
          <span className={`secv-dot ${image?.image ? "ok" : image?.docker === "running" ? "off" : "warn"}`} aria-hidden />
        </button>
        {projects.length > 0 && <span className="team-label secv-group">{t("Por projeto")}</span>}
        {projects.map((p) => (
          <button key={p.id} className={`agent-item${pane === "zap" && chosen && zapProjectId === p.id ? " on" : ""}`} onClick={() => useUi.getState().openSecurity("zap", p.id)}>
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
        <p className="muted secv-foot">{t("Tudo roda neste computador. Os tokens ficam cifrados aqui e nunca vão para os agentes.")}</p>
      </aside>
      <section className="agents-main">{pane === "zap" ? <ZapPane image={image} setImage={setImage} /> : pane === "how" ? <HowPane /> : <SonarPane />}</section>
    </main>
  );
}
