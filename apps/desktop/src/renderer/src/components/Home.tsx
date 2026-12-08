import { Check, ChevronRight, Cpu, FolderOpen, Plus, ShieldCheck, TriangleAlert, Undo2 } from "lucide-react";
import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import type { InstalledClis } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import simbolo from "../assets/malha-simbolo.svg";
import { intlLocale, t } from "../lib/i18n";
import { ago, sessionStatus, visibleSessions } from "../lib/sessions";
import { builtinMember, squadOf } from "../lib/squad";
import { useActivities } from "../state/activities";
import { useAgents } from "../state/agents";
import { useProjects } from "../state/projects";
import { useSettings } from "../state/settings";
import { useUi } from "../state/ui";
import { AgentAvatar } from "./AgentAvatar";
import { addProject, openSession, STATUS_TEXT, StatusMark, useProjectSessions } from "./Sessions";

// O Início: a tela que abre o app. Um pedido grande no centro (vira uma sessão nova no projeto escolhido), o que
// precisa de você, as sessões para continuar e os projetos. Sem projeto ainda, mostra o primeiro uso.

const SUGGESTIONS = ["Explique como este projeto está organizado", "Revise o que mudou desde o último commit", "Escreva testes para o que ainda não tem"];

export function HomeView() {
  const projects = useProjects((s) => s.list);
  const loaded = useProjects((s) => s.loaded);
  if (loaded && projects.length === 0) {
    return (
      <main className="home-page">
        <FirstUse />
      </main>
    );
  }
  return (
    <main className="home-page">
      <Home />
    </main>
  );
}

function Home() {
  const projects = useProjects((s) => s.list);
  const currentId = useProjects((s) => s.currentId);
  const agents = useAgents((s) => s.agents);
  const actives = useActivities((s) => s.list);
  const sessions = useProjectSessions(projects, currentId);
  const [projectId, setProjectId] = useState<string>(currentId ?? projects[0]?.id ?? "");
  const [text, setText] = useState("");
  const chosen = projects.find((p) => p.id === projectId) ?? projects[0] ?? null;

  // Todas as sessões ativas, de todos os projetos, das mais recentes para as mais antigas.
  const all = useMemo(
    () =>
      projects
        .flatMap((p) => visibleSessions(sessions[p.id] ?? [], 50).map((c) => ({ project: p, conv: c, status: sessionStatus(c, actives) })))
        .sort((a, b) => b.conv.updatedAt.localeCompare(a.conv.updatedAt)),
    [projects, sessions, actives],
  );
  const waiting = all.filter((x) => x.status === "waiting");
  const recent = all.filter((x) => x.status !== "waiting").slice(0, 5);

  const start = () => {
    const ask = text.trim();
    if (!ask || !chosen) return;
    useUi.getState().setPendingAsk({ projectId: chosen.id, text: ask });
    if (useProjects.getState().currentId !== chosen.id) useProjects.getState().select(chosen.id);
    useUi.getState().setView("team");
    useUi.getState().setSessionTab("chat");
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      start();
    }
  };
  const today = new Date().toLocaleDateString(intlLocale(), { weekday: "long", day: "numeric", month: "long" });

  return (
    <div className="home">
      <div className="home-glow" aria-hidden />
      <div className="home-inner">
        <span className="home-date">{today.charAt(0).toUpperCase() + today.slice(1)}</span>
        <h1 className="home-title">{t("O que o time faz hoje?")}</h1>

        <div className="home-composer">
          <label className="sr-only" htmlFor="home-ask">
            {t("Pedido para o time")}
          </label>
          <textarea id="home-ask" rows={2} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} placeholder={t("Descreva o que precisa. O time lê o projeto antes de mexer.")} autoFocus />
          <div className="home-composer-bar">
            <label className="home-project">
              <span className="sr-only">{t("Projeto")}</span>
              {chosen && <AgentAvatar icon={chosen.icon} name={chosen.name} size={16} />}
              <select value={chosen?.id ?? ""} onChange={(e) => setProjectId(e.target.value)}>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <span className="spacer" />
            <span className="home-hint">{t("Enter começa uma sessão")}</span>
            <button className="primary" disabled={!text.trim() || !chosen} onClick={start}>
              {t("Começar")}
            </button>
          </div>
        </div>
        <div className="home-chips">
          {SUGGESTIONS.map((s) => (
            <button key={s} className="home-chip" onClick={() => setText(t(s))}>
              {t(s)}
            </button>
          ))}
        </div>

        {waiting.length > 0 && (
          <section className="home-section" aria-label={t("Precisa de você")}>
            <span className="home-label">{t("Precisa de você")}</span>
            {waiting.map(({ project, conv }) => {
              const run = actives.find((r) => r.conversationId === conv.id);
              return (
                <button key={conv.id} className="home-wait" onClick={() => openSession(project.id, conv.id)}>
                  <TriangleAlert size={16} aria-hidden />
                  <span className="home-wait-text">
                    <strong>
                      {conv.title} <span className="muted">· {project.name}</span>
                    </strong>
                    <span>{t("{n} aprovação(ões) ou permissão(ões) esperando", { n: run?.waiting ?? 1 })}</span>
                  </span>
                  <span className="home-open">
                    {t("Abrir")} <ChevronRight size={13} aria-hidden />
                  </span>
                </button>
              );
            })}
          </section>
        )}

        {recent.length > 0 && (
          <section className="home-section" aria-label={t("Continuar")}>
            <span className="home-label">{t("Continuar")}</span>
            <ul className="home-recent">
              {recent.map(({ project, conv, status }) => (
                <li key={conv.id}>
                  <button onClick={() => openSession(project.id, conv.id)}>
                    <StatusMark status={status} />
                    <span className="home-recent-title">{conv.title}</span>
                    <span className="home-recent-project">{project.name}</span>
                    <span className={`home-recent-state ${status}`}>{STATUS_TEXT[status]()}</span>
                    <span className="home-recent-when">{ago(conv.updatedAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="home-section" aria-label={t("Projetos")}>
          <span className="home-label">{t("Projetos")}</span>
          <div className="home-projects">
            {projects.map((p) => {
              const list = visibleSessions(sessions[p.id] ?? [], 50);
              const last = list[0]?.updatedAt;
              const members = squadOf(p, agents).members;
              return (
                <button
                  key={p.id}
                  className="home-project-card"
                  onClick={() => {
                    useProjects.getState().select(p.id);
                    useUi.getState().setView("team");
                  }}
                  title={p.repo}
                >
                  <span className="home-project-head">
                    <AgentAvatar icon={p.icon} name={p.name} size={22} />
                    <strong>{p.name}</strong>
                  </span>
                  <code className="home-project-path">{p.repo}</code>
                  <span className="home-project-foot">
                    <span className="home-project-team">
                      {members.slice(0, 4).map((m) => (
                        <AgentAvatar key={m.nodeId} icon={m.icon} name={m.name} size={16} title={m.name} />
                      ))}
                    </span>
                    <span className="spacer" />
                    {list.length === 1 ? t("1 sessão") : t("{n} sessões", { n: list.length })}
                    {last ? ` · ${ago(last)}` : ""}
                  </span>
                </button>
              );
            })}
            <button className="home-project-card add" onClick={() => void addProject()}>
              <Plus size={18} aria-hidden />
              <span>{t("Adicionar projeto")}</span>
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}

/** O primeiro uso: o que o Malha é, os três passos para começar e como é uma sessão. */
export function FirstUse() {
  const settings = useSettings((s) => s.settings);
  const error = useProjects((s) => s.error);
  const [busy, setBusy] = useState(false);
  // O que está instalado de verdade (procurado de novo quando as configurações fecham: a pessoa pode ter instalado agora).
  const settingsOpen = useUi((s) => s.settingsOpen);
  const [found, setFound] = useState<InstalledClis | null>(null);
  useEffect(() => {
    if (!settingsOpen) void bridge.settings.installed().then(setFound, () => setFound({ claude: null, codex: null }));
  }, [settingsOpen]);
  // A fonte padrão é o Claude Code. Quem só tem o Codex instalado já começa com ele, sem precisar achar a troca.
  useEffect(() => {
    if (settings?.provider === "claude-code" && found && !found.claude && found.codex) void useSettings.getState().update({ provider: "codex" });
  }, [settings?.provider, found]);
  const aiReady =
    !!settings &&
    (settings.provider === "api" ? settings.hasApiKey : settings.provider === "codex" ? !!found?.codex : !!found?.claude);
  const source =
    !settings || settings.provider === "claude-code"
      ? t("Claude Code instalado neste computador")
      : settings.provider === "codex"
        ? t("Codex instalado neste computador")
        : t("Sua chave da Anthropic");
  const pick = async () => {
    setBusy(true);
    await addProject();
    setBusy(false);
  };
  const lead = builtinMember("dev").name;
  const rev = builtinMember("rev").name;
  return (
    <div className="first">
      <div className="home-glow" aria-hidden />
      <div className="first-inner">
        <div className="first-main">
          <img className="first-mark" src={simbolo} alt="" width={44} height={44} draggable={false} />
          <h1 className="first-title">{t("Um time de IA trabalhando na pasta do seu projeto.")}</h1>
          <p className="first-lede">{t("Você conversa com um líder. Ele lê o código, chama especialistas quando precisa, muda e testa — e você vê cada passo.")}</p>
          <ol className="first-steps">
            <li className={aiReady ? "done" : "now"}>
              <span className="first-n">{aiReady ? <Check size={14} strokeWidth={2.4} /> : "1"}</span>
              <div className="first-step">
                <strong>{t("Conectar a IA")}</strong>
                <div className="first-ai">
                  <Cpu size={16} aria-hidden />
                  <span className="first-ai-text">{aiReady ? source : t("Use o Claude Code ou o Codex instalados, ou a sua chave da Anthropic.")}</span>
                  {aiReady && <span className="first-ok">{t("pronta")}</span>}
                  <button className="link-btn" onClick={() => useUi.getState().setSettings(true)}>
                    {aiReady ? t("trocar") : t("Conectar")}
                  </button>
                </div>
              </div>
            </li>
            <li className={aiReady ? "now" : ""}>
              <span className="first-n">2</span>
              <div className="first-step">
                <strong>{t("Escolher a pasta do projeto")}</strong>
                <div className="first-folder">
                  <FolderOpen size={24} strokeWidth={1.4} aria-hidden />
                  <span>{t("O projeto ganha o nome da pasta. Os arquivos continuam no seu computador.")}</span>
                  <button className="primary" disabled={busy} onClick={() => void pick()}>
                    <FolderOpen size={14} aria-hidden /> {busy ? t("Criando…") : t("Escolher a pasta")}
                  </button>
                  {error && <p className="field-error">{error}</p>}
                </div>
              </div>
            </li>
            <li>
              <span className="first-n">3</span>
              <div className="first-step">
                <strong>{t("Fazer o primeiro pedido")}</strong>
                <span className="muted">{t("Como numa conversa: “explique como este projeto está organizado”.")}</span>
              </div>
            </li>
          </ol>
        </div>

        <aside className="first-side" aria-label={t("Como é uma sessão")}>
          <span className="home-label">{t("Como é uma sessão")}</span>
          <div className="first-demo" aria-hidden>
            <div className="first-demo-head">
              <span className="live-dot" /> {t("Paginação dos pedidos")}
            </div>
            <div className="first-demo-body">
              <div className="first-you">
                <span>{t("Você")}</span>
                {t("Coloque paginação na lista de pedidos, 20 por página.")}
              </div>
              <div className="first-agent">
                <span>{lead}</span>
                {t("Mudei a lista e criei o componente de paginação. Vou pedir uma conferência.")}
              </div>
              <div className="first-handoff">{t("{a} chamou {b}", { a: lead, b: rev })}</div>
              <div className="first-agent boxed">
                <span>{rev}</span>
                {t("O filtro vem antes da paginação, certo. 42 testes passaram.")}
              </div>
            </div>
            <div className="first-demo-fio">
              <span>
                <i className="tone-run" />
                {t("{name} começou", { name: lead })}
              </span>
              <span>
                <i className="tone-call" />
                {t("chamou {name}", { name: rev })}
              </span>
              <span>
                <i className="tone-ok" />
                {t("42 testes ok")}
              </span>
            </div>
          </div>
          <div className="first-facts">
            <div>
              <ShieldCheck size={16} aria-hidden />
              <strong>{t("Pede antes")}</strong>
              <span>{t("comandos e mudanças fora da regra")}</span>
            </div>
            <div>
              <Undo2 size={16} aria-hidden />
              <strong>{t("Desfaz")}</strong>
              <span>{t("cada pedido tem um ponto de volta")}</span>
            </div>
            <div>
              <FolderOpen size={16} aria-hidden />
              <strong>{t("Na sua pasta")}</strong>
              <span>{t("sem subir o projeto para lugar nenhum")}</span>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
