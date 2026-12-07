import {
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleDashed,
  Code2,
  Crown,
  FileCode,
  FileText,
  FolderOpen,
  Globe,
  Lightbulb,
  GitPullRequest,
  ListChecks,
  MessagesSquare,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Send,
  Square,
  SquareTerminal,
  Terminal,
  Undo2,
  Wrench,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { AgentProfile } from "@malha/conversation";
import type { RunEvent } from "@malha/engine/types";
import {
  CONNECTOR_IDS,
  RECEIPT_CHECK_KINDS,
  TEAM_MAX_MEMBERS,
  type ConnectorId,
  type ChatMessage,
  type PrStatus,
  type Project,
  type ProjectCheck,
  type ReceiptCheck,
  type ReceiptCheckKind,
  type RequestChanges,
  type RequestReceipt,
} from "../../../shared/api";
import { fenceExternal } from "../../../shared/tickets";
import { lessonKey, type Lesson } from "../../../shared/lessons";
import { bridge } from "../lib/bridge";
import { validateGraph } from "../lib/flow";
import { groupMessages, type GroupMessage } from "../lib/groupChat";
import { t } from "../lib/i18n";
import { loadPref, savePref } from "../lib/prefs";
import { COSMOS_KEYS } from "../lib/cosmos";
import { baseName } from "../lib/projectPath";
import { bigChange, checkDetail, checkTrend, receiptCheckLabel, resumeText, ruleFromCorrection } from "../lib/receipt";
import { formatDuration } from "../lib/report";
import { eventList } from "../lib/runview";
import {
  agentMember,
  builtinMember,
  LESSONS_HEADING,
  mentionOf,
  mentionSuggestions,
  readRules,
  SQUAD_ROLES,
  squadGraph,
  squadGraphId,
  squadOf,
  teamCandidates,
  teamLessonLines,
  teamOf,
  typingAt,
  writeRules,
  writeSection,
  type Squad,
  type SquadMember,
  type SquadRole,
} from "../lib/squad";
import { tokensText } from "../lib/tokens";
import { compact } from "../lib/usageView";
import { conversationCost, economyTip, type EconomyTip } from "../lib/costTips";
import { errorText } from "../lib/errors";
import { useActivities } from "../state/activities";
import { useAgents } from "../state/agents";
import { useChat } from "../state/chat";
import { useProjects } from "../state/projects";
import { useSettings } from "../state/settings";
import { useRun } from "../state/run";
import { useUi, type SessionTab } from "../state/ui";
import { Asks, ChatLabels, openReport } from "./ChatPanel";
import { AgentAvatar } from "./cosmos/AgentAvatar";
import { AttachButton, AttachmentChips, FileList, useAttachments } from "./Files";
import { ChangesView } from "./ChangesView";
import { Markdown } from "./Markdown";
import { ProjectConsole } from "./ProjectConsole";
import { SessionRail, SessionTabs } from "./Sessions";
import { ProjectActions } from "./ActionsView";
import { BrowserPanel, useBrowserState } from "./BrowserPanel";

// Conversa: a tela principal do Malha. Um projeto por aba; em cada um, você pede como pediria ao Claude e o time
// trabalha à vista: um agente conversa com você (o Dev, por padrão) e chama os outros do time quando vale a pena; com
// "@nome", a mensagem vai direto para outro. No fim, você decide se leva para o projeto.

const usd = (n: number) => t("US$ {value}", { value: n < 0.01 && n > 0 ? n.toFixed(4) : n.toFixed(2) });

// Eventos das respostas já gravadas: buscados uma vez por resposta.
const eventCache = new Map<string, Promise<RunEvent[]>>();
function useRunEvents(runId: string | undefined): readonly RunEvent[] | null {
  const [events, setEvents] = useState<readonly RunEvent[] | null>(null);
  useEffect(() => {
    if (!runId) return;
    let alive = true;
    let p = eventCache.get(runId);
    if (!p) {
      p = bridge.history.events(runId).catch(() => []);
      eventCache.set(runId, p);
    }
    void p.then((e) => alive && setEvents(e));
    return () => {
      alive = false;
    };
  }, [runId]);
  return events;
}

// ── O time e as regras ───────────────────────────────────────────────────

function useRules(project: Project) {
  const [md, setMd] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setMd(null);
    bridge.projects
      .instructions(project.id)
      .then((r) => alive && setMd(r.text))
      .catch(() => alive && setMd(""));
    return () => {
      alive = false;
    };
  }, [project.id, project.repo]);
  const rules = md === null ? [] : readRules(md);
  const save = async (next: string[]) => {
    const base = md ?? (await bridge.projects.instructions(project.id)).text;
    const r = await bridge.projects.setInstructions(project.id, writeRules(base, next));
    setMd(r.text);
  };
  /** Troca a seção de lições do CLAUDE.md por estas linhas. */
  const writeLessons = async (lines: string[]) => {
    const base = md ?? (await bridge.projects.instructions(project.id)).text;
    const r = await bridge.projects.setInstructions(project.id, writeSection(base, LESSONS_HEADING, lines));
    setMd(r.text);
  };
  return { rules, loaded: md !== null, add: (rule: string) => save([...rules, rule]), remove: (i: number) => save(rules.filter((_, k) => k !== i)), writeLessons };
}

/** Leva as lições ligadas de cada um do time para a seção "Lições do time" do CLAUDE.md: versionadas com o código, valem
 *  para quem clonar o projeto (mesmo sem o Malha). No Malha elas continuam guardadas e editáveis como antes. */
function ExportLessons({ project, squad, rules }: { project: Project; squad: Squad; rules: ReturnType<typeof useRules> }) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const graphId = squadGraphId(project.id);
      const byNode = new Map<string, Lesson[]>();
      for (const m of squad.members) byNode.set(m.nodeId, await bridge.lessons.list(lessonKey(graphId, { id: m.nodeId, ...(m.agentId ? { agentId: m.agentId } : {}) })));
      const lines = teamLessonLines(squad.members, (id) => byNode.get(id) ?? []);
      if (lines.length === 0) {
        useUi.getState().notify({ kind: "info", text: t("O time ainda não tem lições. Elas nascem quando você corrige um trabalho.") });
        return;
      }
      await rules.writeLessons(lines);
      useUi.getState().notify({ kind: "info", text: t("{n} lição(ões) no CLAUDE.md, na seção Lições do time. Faça commit para levar junto com o código.", { n: lines.length }) });
    } catch (err) {
      useUi.getState().notify({ kind: "error", text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <button className="link-btn team-reset" disabled={busy} onClick={() => void run()} title={t("Escreve o que cada um do time aprendeu no CLAUDE.md do projeto, para ir junto com o código")}>
      {busy ? t("Levando…") : t("Levar as lições para o repositório")}
    </button>
  );
}

function TeamSide({ project, squad, agents, status, rules, busy }: { project: Project; squad: Squad; agents: AgentProfile[]; status: Record<string, string | undefined>; rules: ReturnType<typeof useRules>; busy: boolean }) {
  const keys = new Set(squad.members.map((m) => m.key));
  const roles = SQUAD_ROLES.filter((r) => !keys.has(r));
  const candidates = teamCandidates(project, agents).filter((a) => !keys.has(`agent:${a.id}`));
  const full = squad.members.length >= TEAM_MAX_MEMBERS;
  const save = (members: SquadMember[], lead: SquadMember) => useProjects.getState().setTeam(project.id, teamOf({ members, lead }));
  const add = (key: string) => {
    const a = candidates.find((x) => `agent:${x.id}` === key);
    const m = a ? agentMember(a) : (SQUAD_ROLES as readonly string[]).includes(key) ? builtinMember(key as SquadRole) : null;
    if (m) void save([...squad.members, m], squad.lead);
  };
  const lockTitle = busy ? t("Mude o time quando o pedido em andamento terminar") : undefined;
  return (
    <aside className="team-side" aria-label={t("Time e regras")}>
      <span className="team-label">{t("Seu time")}</span>
      {squad.members.map((m) => {
        const isLead = m.key === squad.lead.key;
        return (
          <div key={m.key} className={`team-member${m.role ? ` role-${m.role}` : ""}${status[m.nodeId] ? " busy" : ""}${isLead ? " lead" : ""}`}>
            <AgentAvatar icon={m.icon} size={28} working={!!status[m.nodeId]} />
            <span className="team-member-text">
              <strong title={m.name}>
                {m.name}
                {isLead && <Crown size={11} className="team-crown" aria-label={t("conversa com você")} />}
              </strong>
              <span title={isLead ? undefined : m.about}>{status[m.nodeId] ?? (isLead ? t("conversa com você") : m.about)}</span>
            </span>
            {!isLead && (
              <span className="team-member-actions">
                <button className="icon-btn" disabled={busy} onClick={() => void save(squad.members, m)} title={lockTitle ?? t("{name} passa a conversar com você", { name: m.name })} aria-label={t("{name} passa a conversar com você", { name: m.name })}>
                  <Crown size={13} />
                </button>
                <button className="icon-btn" disabled={busy} onClick={() => void save(squad.members.filter((x) => x.key !== m.key), squad.lead)} title={lockTitle ?? t("Tirar {name} do time", { name: m.name })} aria-label={t("Tirar {name} do time", { name: m.name })}>
                  <X size={13} />
                </button>
              </span>
            )}
          </div>
        );
      })}
      {(roles.length > 0 || candidates.length > 0) && (
        <select className="team-add" value="" disabled={busy || full} title={full ? t("O time tem no máximo {n} agentes", { n: TEAM_MAX_MEMBERS }) : lockTitle} onChange={(e) => e.target.value && add(e.target.value)} aria-label={t("Adicionar ao time")}>
          <option value="">{t("+ Adicionar ao time…")}</option>
          {roles.length > 0 && (
            <optgroup label={t("Do Malha")}>
              {roles.map((r) => (
                <option key={r} value={r}>
                  {builtinMember(r).name} · {builtinMember(r).about}
                </option>
              ))}
            </optgroup>
          )}
          {candidates.length > 0 && (
            <optgroup label={t("Seus agentes")}>
              {candidates.map((a) => (
                <option key={a.id} value={`agent:${a.id}`}>
                  {a.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      )}
      {squad.custom && (
        <button className="link-btn team-reset" disabled={busy} onClick={() => void useProjects.getState().setTeam(project.id, null)} title={lockTitle}>
          {t("Voltar ao time padrão")}
        </button>
      )}
      <p className="team-hint">{t("Quem tem a coroa conversa com você e chama os outros quando precisa. Para falar direto com alguém, escreva @nome na conversa.")}</p>
      <span className="team-label">{t("Regras do time")}</span>
      {rules.rules.length === 0 ? (
        <p className="team-hint">{t("Nenhuma ainda. Escreva /regra na conversa para criar uma.")}</p>
      ) : (
        <ul className="team-rules">
          {rules.rules.map((r, i) => (
            <li key={`${i}-${r}`}>
              <span>{r}</span>
              <button className="icon-btn" onClick={() => void rules.remove(i).catch((err) => useUi.getState().notify({ kind: "error", text: errorText(err) }))} aria-label={t("Apagar a regra")} title={t("Apagar a regra")}>
                <X size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="team-hint">{t("Ficam no CLAUDE.md do projeto: todo agente recebe em cada pedido.")}</p>
      <ExportLessons project={project} squad={squad} rules={rules} />
      <TeamActions project={project} lead={squad.lead.name} busy={busy} />
      <TeamConnectors project={project} lead={squad.lead.name} busy={busy} />
      <ChecksSetting project={project} busy={busy} />
    </aside>
  );
}

/** As Ações que quem conversa com você pode usar neste projeto. Na tela na hora; o projeto salvo chega depois. */
function TeamActions({ project, lead, busy }: { project: Project; lead: string; busy: boolean }) {
  const [on, setOn] = useState(project.actions ?? []);
  useEffect(() => setOn(project.actions ?? []), [project.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const change = (next: string[]) => {
    setOn(next);
    void useProjects.getState().setActions(project.id, next);
  };
  return (
    <>
      <span className="team-label">{t("Ações")}</span>
      <ProjectActions value={on} onChange={change} busy={busy} />
      <p className="team-hint">{t("{name} pode usar as marcadas. Antes de mandar algo para fora, pede sua confirmação com o conteúdo.", { name: lead })}</p>
    </>
  );
}

/** Os conectores do Malha que quem conversa com você pode usar (o navegador embutido; o e-mail). */
function TeamConnectors({ project, lead, busy }: { project: Project; lead: string; busy: boolean }) {
  const [on, setOn] = useState(() => new Set<ConnectorId>(project.connectors ?? []));
  const [mailReady, setMailReady] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    bridge.email.status().then(
      (s) => alive && setMailReady(s.configured && s.hasPassword),
      () => alive && setMailReady(false),
    );
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => setOn(new Set(project.connectors ?? [])), [project.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (k: ConnectorId) => {
    const next = new Set(on);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    setOn(next);
    void useProjects.getState().setConnectors(project.id, CONNECTOR_IDS.filter((x) => next.has(x)));
  };
  return (
    <>
      <span className="team-label">{t("Conectores")}</span>
      <div className="team-checks">
        <label title={t("O navegador embutido: abre sites, lê, clica e preenche. Você vê ao lado da conversa.")}>
          <input type="checkbox" checked={on.has("navegador")} disabled={busy} onChange={() => toggle("navegador")} />
          <span>{t("Navegador")}</span>
        </label>
        <label title={mailReady ? t("A sua caixa de e-mail: lê, busca e responde. Cada envio pede sua confirmação.") : t("Configure a conta antes, na Loja → E-mail.")}>
          <input type="checkbox" checked={on.has("email")} disabled={busy || (!mailReady && !on.has("email"))} onChange={() => toggle("email")} />
          <span>{t("E-mail")}</span>
        </label>
      </div>
      <p className="team-hint">
        {t("{name} pode usar os marcados. Ler é livre; clicar num site e enviar e-mail pedem sua confirmação.", { name: lead })}{" "}
        {mailReady === false && (
          <button type="button" className="link-btn" onClick={() => useUi.getState().setView("store")}>
            {t("Configurar o e-mail na Loja")}
          </button>
        )}
      </p>
    </>
  );
}

/** As conferências depois de cada pedido: só as que o projeto tem. Ligar faz o Malha rodar os scripts dele sozinho. */
function ChecksSetting({ project, busy }: { project: Project; busy: boolean }) {
  const [found, setFound] = useState<ProjectCheck[] | null>(null);
  useEffect(() => {
    let alive = true;
    setFound(null);
    bridge.projects
      .checks(project.id)
      .then((c) => alive && setFound(c))
      .catch(() => alive && setFound([]));
    return () => {
      alive = false;
    };
  }, [project.id, project.repo]);
  // Na tela na hora (o projeto salvo chega depois): dois cliques seguidos não perdem o primeiro.
  const [on, setOn] = useState(() => new Set(project.checks ?? []));
  useEffect(() => setOn(new Set(project.checks ?? [])), [project.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (k: ReceiptCheckKind) => {
    const next = new Set(on);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    setOn(next);
    void useProjects.getState().setChecks(project.id, RECEIPT_CHECK_KINDS.filter((x) => next.has(x)));
  };
  if (found === null) return null;
  return (
    <>
      <span className="team-label">{t("Conferir depois de cada pedido")}</span>
      {found.length === 0 ? (
        <p className="team-hint">{t("Não achei scripts de tipos, lint ou testes neste projeto.")}</p>
      ) : (
        <>
          <div className="team-checks">
            {found.map((c) => (
              <label key={c.kind} title={c.command}>
                <input type="checkbox" checked={on.has(c.kind)} disabled={busy} onChange={() => toggle(c.kind)} />
                <span>{receiptCheckLabel(c.kind)}</span> <code>{c.command}</code>
              </label>
            ))}
          </div>
          <p className="team-hint">{t("Quando um pedido muda arquivos, o Malha roda estes comandos do projeto e mostra no recibo como ficou e como estava antes.")}</p>
        </>
      )}
    </>
  );
}

// ── A conversa de grupo ─────────────────────────────────────────────────


function YouSay({ text, to, sending }: { text: string; to?: string; sending?: boolean }) {
  return (
    <div className={`gc-msg role-you${sending ? " sending" : ""}`}>
      <div className="gc-body">
        <div className="gc-head">
          <strong>{t("Você")}</strong>
          {to && <span className="gc-to">{t("recado para {who}", { who: to })}</span>}
          {sending && <span className="gc-to">{t("chega a ele no próximo passo…")}</span>}
        </div>
        <div className="gc-bubble">{text}</div>
      </div>
    </div>
  );
}

/** As ferramentas que o Dev usou entre duas falas, numa linha que abre a lista. */
function Steps({ steps }: { steps: string[] }) {
  const [open, setOpen] = useState(false);
  const last = steps.at(-1) ?? "";
  return (
    <div className="gc-steps">
      <button className="link-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <Wrench size={12} aria-hidden /> {steps.length === 1 ? t("1 passo") : t("{n} passos", { n: steps.length })}
        {!open && <span className="gc-steps-last">{last}</span>}
      </button>
      {open && (
        <ul>
          {steps.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AgentSays({ m, members }: { m: GroupMessage; members: SquadMember[] }) {
  const me = members.find((x) => x.nodeId === m.nodeId);
  if (m.fromYou) return <YouSay text={m.text} to={m.to ? (me?.name ?? m.nodeId) : undefined} />;
  if (m.steps) return <Steps steps={m.steps} />;
  return <AgentBubble m={m} members={members} me={me} />;
}

function AgentBubble({ m, members, me }: { m: GroupMessage; members: SquadMember[]; me: SquadMember | undefined }) {
  const to = m.to === "you" ? t("você") : members.find((x) => x.nodeId === m.to)?.name;
  const [open, setOpen] = useState(false);
  const long = m.text.length > 900 || m.text.split("\n").length > 14;
  return (
    <div className={`gc-msg role-${me?.role ?? "dev"}`}>
      <AgentAvatar icon={me?.icon ?? "lua"} size={30} still />
      <div className="gc-body">
        <div className="gc-head">
          <strong>{me?.name ?? m.nodeId}</strong>
          {to && <span className="gc-to">{m.call ? t("pede a {who}", { who: to }) : t("para {who}", { who: to })}</span>}
          {m.visit > 1 && !m.live && <span className="gc-to">{t("{n}ª vez", { n: m.visit })}</span>}
        </div>
        <div className={`gc-bubble${long && !open ? " clamped" : ""}`}>
          {m.failed ? <p className="field-error">{m.failed}</p> : m.text ? <Markdown text={m.text} /> : <p className="muted">{t("(sem texto)")}</p>}
        </div>
        {long && (
          <button className="link-btn" onClick={() => setOpen((o) => !o)}>
            {open ? t("mostrar menos") : t("ver tudo")}
          </button>
        )}
        {m.review && <span className={`gc-stamp ${m.review.approved ? "ok" : "bad"}`}>{m.review.approved ? (m.review.round ? t("aprovado · depois de {n} volta(s)", { n: m.review.round }) : t("aprovado de primeira")) : t("reprovado · {n}ª volta para corrigir", { n: m.review.round })}</span>}
        {m.changedFiles > 0 && <span className="gc-meta">{m.changedFiles === 1 ? t("mexeu em 1 arquivo") : t("mexeu em {n} arquivos", { n: m.changedFiles })}</span>}
      </div>
    </div>
  );
}

/** O PR da conversa: o CI, os comentários de quem revisou e o caminho de volta para o time. */
function PrCycle({ conversationId, opened, lead, ask }: { conversationId: string; opened: number; lead: string; ask: (text: string) => void }) {
  const busy = useChat((s) => s.busy);
  const notify = useUi((s) => s.notify);
  const [status, setStatus] = useState<PrStatus | null | undefined>(undefined);
  const [working, setWorking] = useState<"load" | "send" | "push" | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    setWorking("load");
    bridge.chat
      .prStatus(conversationId)
      .then((s) => alive && setStatus(s))
      .catch(() => alive && setStatus(null))
      .finally(() => alive && setWorking(null));
    return () => {
      alive = false;
    };
  }, [conversationId, opened, tick]);
  if (!status) return null;
  const count = (st: string) => status.checks.filter((c) => c.state === st).length;
  const [pass, fail, pending] = [count("pass"), count("fail"), count("pending")];
  const feedback = async () => {
    setWorking("send");
    try {
      ask(await bridge.chat.prFeedback(conversationId));
    } catch (err) {
      notify({ kind: "error", text: errorText(err) });
    } finally {
      setWorking(null);
    }
  };
  const push = async () => {
    setWorking("push");
    try {
      await bridge.chat.prPush(conversationId);
      notify({ kind: "info", text: t("Enviado ao pull request: o CI roda de novo.") });
      setTick((x) => x + 1);
    } catch (err) {
      notify({ kind: "error", text: errorText(err) });
    } finally {
      setWorking(null);
    }
  };
  return (
    <div className="gc-pr">
      <a className="tl-link" href={status.url} target="_blank" rel="noreferrer">
        <GitPullRequest size={13} aria-hidden /> {t("PR #{n}", { n: status.number })}
      </a>
      {status.state !== "OPEN" ? (
        <span className="muted">{status.state === "MERGED" ? t("mesclado") : t("fechado")}</span>
      ) : (
        <>
          <span className="muted">
            {status.checks.length === 0
              ? t("sem CI")
              : [pass && t("{n} passou(aram)", { n: pass }), fail && t("{n} falhou(aram)", { n: fail }), pending && t("{n} rodando", { n: pending })].filter(Boolean).join(" · ")}
            {status.comments.length > 0 && ` · ${status.comments.length === 1 ? t("1 comentário") : t("{n} comentários", { n: status.comments.length })}`}
          </span>
          <button className="icon-btn" disabled={working !== null} onClick={() => setTick((x) => x + 1)} title={t("Ver de novo como está o PR")} aria-label={t("Atualizar")}>
            <RefreshCw size={13} />
          </button>
          {(fail > 0 || status.comments.length > 0) && (
            <button className="link-btn" disabled={busy || working !== null} onClick={() => void feedback()} title={t("Manda o log do CI que falhou e os comentários para {name} corrigir", { name: lead })}>
              <Send size={12} aria-hidden /> {working === "send" ? t("Juntando…") : t("Mandar CI e comentários para {name}", { name: lead })}
            </button>
          )}
          <button className="link-btn" disabled={busy || working !== null} onClick={() => void push()} title={t("Envia ao PR o que o time fez desde que ele foi aberto")}>
            <GitPullRequest size={12} aria-hidden /> {working === "push" ? t("Enviando…") : t("Enviar mudanças ao PR")}
          </button>
        </>
      )}
    </div>
  );
}

function Decide({ last, git, lead, ask }: { last: ChatMessage; git: boolean; lead: string; ask: (text: string) => void }) {
  const current = useChat((s) => s.current);
  const busy = useChat((s) => s.busy);
  const act = useChat((s) => s.act);
  const reveal = useChat((s) => s.reveal);
  const [pr, setPr] = useState<{ url: string } | "opening" | null>(null);
  const [opened, setOpened] = useState(0);
  if (!current || current.state !== "active" || busy || last.status !== "completed") return null;
  if (!current.branch) {
    if (git) return null;
    return (
      <div className="gc-decide">
        <span className="muted">{t("A pasta não é um repositório git: o time mexeu direto nela, sem ponto de restauração.")}</span>
        <div className="row">
          <button onClick={() => void reveal()}>
            <FolderOpen size={13} aria-hidden /> {t("Abrir a pasta")}
          </button>
        </div>
      </div>
    );
  }
  const confirm = (kind: "integrate" | "discard") => {
    const ok = window.confirm(
      kind === "integrate"
        ? t("Levar o que o time fez (branch \"{branch}\") para o seu projeto?\n\nA conversa termina e o worktree é removido.", { branch: current.branch! })
        : t("Jogar fora tudo o que o time fez nesta conversa (branch \"{branch}\")?", { branch: current.branch! }),
    );
    if (ok) void act(kind);
  };
  const openPr = async () => {
    setPr("opening");
    try {
      setPr(await bridge.chat.pullRequest(current.id));
      setOpened((x) => x + 1);
    } catch (err) {
      setPr(null);
      useUi.getState().notify({ kind: "error", text: errorText(err) });
    }
  };
  return (
    <div className="gc-decide">
      <strong>{t("Levo para o seu projeto?")}</strong>
      <span className="muted">
        {t("Tudo está na branch")} <code>{current.branch}</code>
      </span>
      <div className="row">
        <button className="primary" onClick={() => confirm("integrate")}>
          {t("Sim, integrar")}
        </button>
        <button onClick={() => useUi.getState().setView("review")}>{t("Ver o que mudou")}</button>
        {pr && pr !== "opening" ? (
          <a className="tl-link" href={pr.url} target="_blank" rel="noreferrer">
            <GitPullRequest size={13} aria-hidden /> {t("Pull request aberto")}
          </a>
        ) : (
          <button disabled={pr === "opening"} onClick={() => void openPr()} title={t("Envia a branch para o GitHub e abre um pull request (precisa do GitHub CLI conectado)")}>
            <GitPullRequest size={13} aria-hidden /> {pr === "opening" ? t("Abrindo…") : t("Abrir pull request")}
          </button>
        )}
        <button className="danger" onClick={() => confirm("discard")}>
          {t("Descartar")}
        </button>
      </div>
      <PrCycle conversationId={current.id} opened={opened} lead={lead} ask={ask} />
    </div>
  );
}

/** O que o pedido mudou na pasta (do começo ao fim), com o diff e o "desfazer". */
function RequestChangesBar({ runId, review }: { runId: string; review?: { name: string; ask: (files: string[]) => void } }) {
  const conversationId = useChat((s) => s.current?.id);
  const busy = useChat((s) => s.busy);
  const notify = useUi((s) => s.notify);
  const [info, setInfo] = useState<RequestChanges | null>(null);
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!conversationId) return;
    let alive = true;
    bridge.chat
      .changes(conversationId, runId)
      .then((r) => alive && setInfo(r))
      .catch(() => alive && setInfo(null));
    return () => {
      alive = false;
    };
  }, [conversationId, runId, tick]);
  const changes = info?.changes;
  if (!conversationId || !changes) return null;
  const n = changes.files.length;
  const undo = async () => {
    if (!window.confirm(t("Desfazer este pedido?\n\nOs arquivos que ele mudou voltam ao que eram antes dele. Os que mudaram de novo depois ficam como estão."))) return;
    setWorking(true);
    try {
      const r = await bridge.chat.undo(conversationId, runId);
      notify({
        kind: r.kept.length ? "error" : "info",
        text: r.kept.length
          ? t("Desfeito em parte: {n} arquivo(s) voltaram; estes mudaram depois e ficaram como estão: {files}", { n: r.restored.length, files: r.kept.join(", ") })
          : t("Pedido desfeito: {n} arquivo(s) voltaram ao que eram.", { n: r.restored.length }),
      });
      setTick((x) => x + 1);
    } catch (err) {
      notify({ kind: "error", text: errorText(err) });
    } finally {
      setWorking(false);
    }
  };
  return (
    <div className={`gc-changes${info.undone ? " undone" : ""}`}>
      <div className="gc-changes-row">
        <button className="link-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
          <FileCode size={13} aria-hidden /> {n === 1 ? t("mudou 1 arquivo") : t("mudou {n} arquivos", { n })}
          <span className="gc-add">+{changes.additions}</span>
          <span className="gc-del">−{changes.deletions}</span>
        </button>
        {info.undone ? (
          <span className="gc-undone">{t("desfeito")}</span>
        ) : (
          info.canUndo && (
            <button className="link-btn" disabled={busy || working} onClick={() => void undo()} title={busy ? t("Espere o pedido em andamento terminar") : t("Volta a pasta ao que era antes deste pedido")}>
              <Undo2 size={13} aria-hidden /> {t("Desfazer este pedido")}
            </button>
          )
        )}
      </div>
      {!open && (
        <ul className="gc-changes-files">
          {changes.files.slice(0, 6).map((f) => (
            <li key={f.path}>
              <code>{f.path}</code>
              {!f.binary && (
                <>
                  <span className="gc-add">+{f.additions}</span>
                  <span className="gc-del">−{f.deletions}</span>
                </>
              )}
            </li>
          ))}
          {n > 6 && <li className="muted">{t("e mais {n}", { n: n - 6 })}</li>}
        </ul>
      )}
      {open && <ChangesView changes={changes} />}
      {review && !info.undone && bigChange(changes) && (
        <div className="gc-suggest">
          <span className="muted">{t("Mudança grande e ninguém revisou.")}</span>
          <button className="link-btn" disabled={busy} onClick={() => review.ask(changes.files.map((f) => f.path))}>
            {t("Pedir revisão a {name}", { name: review.name })}
          </button>
        </div>
      )}
    </div>
  );
}

/** O que o Malha conferiu depois do pedido (rodando os scripts do projeto), comparado com o recibo anterior. */
function ReceiptChecks({ receipt, fix }: { receipt: RequestReceipt; fix?: (c: ReceiptCheck) => void }) {
  const [open, setOpen] = useState<ReceiptCheckKind | null>(null);
  const busy = useChat((s) => s.busy);
  if (receipt.checking) {
    return (
      <div className="gc-receipt" aria-live="polite">
        <span className="live-dot" aria-hidden /> {t("Conferindo o projeto…")}
      </div>
    );
  }
  const checks = receipt.checks ?? [];
  if (!checks.length) return null;
  const shown = checks.find((c) => c.kind === open);
  return (
    <div className="gc-receipt">
      <ListChecks size={13} aria-hidden />
      {checks.map((c) => {
        const trend = checkTrend(c);
        const detail = checkDetail(c);
        return (
          <button key={c.kind} className={`gc-check ${c.ok === null ? "skip" : c.ok ? "ok" : "bad"}`} onClick={() => setOpen((o) => (o === c.kind ? null : c.kind))} aria-expanded={open === c.kind}>
            {c.ok === null ? <CircleDashed size={12} aria-hidden /> : c.ok ? <Check size={12} aria-hidden /> : <X size={12} aria-hidden />}
            {receiptCheckLabel(c.kind)}
            {detail && <span className="muted"> · {detail}</span>}
            {trend === "fixed" && <span className="gc-trend ok">{t("consertou")}</span>}
            {trend === "broke" && <span className="gc-trend bad">{t("quebrou agora")}</span>}
            {trend === "same" && c.ok === false && <span className="gc-trend">{t("já falhava")}</span>}
          </button>
        );
      })}
      {shown && (
        <div className="gc-check-detail">
          <span className="muted">
            <code>{shown.command ?? "—"}</code> · {formatDuration(shown.durationMs)}
          </span>
          {shown.skipped && <p className="muted">{shown.skipped}</p>}
          {shown.problems?.length ? <pre>{shown.problems.join("\n")}</pre> : null}
          {fix && shown.ok === false && (
            <button className="link-btn" disabled={busy} onClick={() => fix(shown)}>
              <Wrench size={12} aria-hidden /> {t("Pedir para consertar")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Você corrigiu o time com algo que vale para outras vezes: guardar como regra? */
function RuleOffer({ id, text, rules }: { id: string; text: string; rules: ReturnType<typeof useRules> }) {
  const key = `malha.ruleOffer.${id}`;
  const [gone, setGone] = useState(() => loadPref(key) === "1");
  const rule = useMemo(() => ruleFromCorrection(text), [text]);
  if (gone || !rule || !rules.loaded || rules.rules.some((r) => r.toLowerCase() === rule.toLowerCase())) return null;
  const close = () => {
    savePref(key, "1");
    setGone(true);
  };
  const keep = async () => {
    try {
      await rules.add(rule);
      close();
      useUi.getState().notify({ kind: "info", text: t("Regra anotada: o time segue a partir do próximo pedido.") });
    } catch (err) {
      useUi.getState().notify({ kind: "error", text: errorText(err) });
    }
  };
  return (
    <div className="gc-rule-offer">
      <BookmarkPlus size={13} aria-hidden />
      <span>
        {t("Guardar como regra do time?")} <em>{rule}</em>
      </span>
      <button className="link-btn" onClick={() => void keep()}>
        {t("Guardar")}
      </button>
      <button className="link-btn" onClick={close}>
        {t("Agora não")}
      </button>
    </div>
  );
}

interface Ask {
  (text: string, to?: SquadMember): void;
}

/** Uma dica para gastar menos, que some quando fechada (por conversa e por tipo de dica). */
function TipLine({ id, tip }: { id: string; tip: EconomyTip }) {
  const pref = `malha.tip.${id}`;
  const [gone, setGone] = useState(() => loadPref(pref) === "1");
  if (gone) return null;
  return (
    <div className="gc-rule-offer gc-tip">
      <Lightbulb size={13} aria-hidden />
      <span>{tip.text}</span>
      <button
        className="link-btn"
        onClick={() => {
          savePref(pref, "1");
          setGone(true);
        }}
      >
        {t("Entendi")}
      </button>
    </div>
  );
}

function MalhaSays({
  m,
  members,
  labels,
  last,
  git,
  asked,
  ask,
  lead,
}: {
  m: ChatMessage;
  members: SquadMember[];
  labels: Record<string, string>;
  last: boolean;
  git: boolean;
  /** O pedido que esta resposta atende. */
  asked?: string;
  ask: Ask;
  /** Quem conversa com você. */
  lead: string;
}) {
  const events = useRunEvents(m.runId ?? undefined);
  const reviewer = members.find((x) => x.role === "rev");
  const reviewed = !!reviewer && !!events?.some((e) => e.type === "node.started" && e.nodeId === reviewer.nodeId);
  const review =
    last && reviewer && !reviewed
      ? {
          name: reviewer.name,
          ask: (files: string[]) =>
            ask(t("revise o que o último pedido mudou ({files}). Veja com git diff e diga se está bom ou o que corrigir.", { files: files.slice(0, 20).join(", ") + (files.length > 20 ? "…" : "") }), reviewer),
        }
      : undefined;
  const fix = last
    ? (c: ReceiptCheck) =>
        ask(
          t("{check} falharam depois do último pedido ({command}). Conserte. A saída do comando:", { check: receiptCheckLabel(c.kind), command: c.command ?? "" }) +
            "\n" +
            fenceExternal("saida", (c.problems ?? []).join("\n")),
        )
    : undefined;
  const changesBar = m.runId ? <RequestChangesBar runId={m.runId} review={review} /> : null;
  const receipt = m.receipt ? <ReceiptChecks receipt={m.receipt} fix={fix} /> : null;
  const agents = useMemo(() => new Set(members.map((x) => x.nodeId)), [members]);
  const said = useMemo(() => (events ? groupMessages(events, agents, agents) : []), [events, agents]);
  const failed = m.status === "failed" || m.status === "cancelled";
  const why = failed ? m.text.split("Não consegui terminar:").at(-1)?.trim() : "";
  const meta = (
    <div className="gc-meta">
      {m.costUsd > 0 ? usd(m.costUsd) : t("na assinatura")}
      {m.usage && ` · ${tokensText(m.usage)}`}
      {m.receipt && ` · ${formatDuration(m.receipt.durationMs)}`}
      {m.runId && (
        <button className="link-btn" onClick={() => void openReport(m.runId!, labels)}>
          <FileText size={12} aria-hidden /> {t("Relatório")}
        </button>
      )}
    </div>
  );
  // Deu certo e o time falou: a resposta já está na conversa; aqui ficam só o custo, o relatório e a decisão.
  if (!failed && said.length) {
    return (
      <>
        {said.map((g) => (
          <AgentSays key={g.key} m={g} members={members} />
        ))}
        <div className="gc-turn-foot">
          {changesBar}
          {receipt}
          {meta}
          {last && <Decide last={m} git={git} lead={lead} ask={ask} />}
        </div>
      </>
    );
  }
  return (
    <>
      {said.map((g) => (
        <AgentSays key={g.key} m={g} members={members} />
      ))}
      <div className="gc-msg role-malha">
        <span className="gc-malha-mark" aria-hidden>
          ⊞
        </span>
        <div className="gc-body">
          <div className="gc-head">
            <strong>Malha</strong>
          </div>
          <div className="gc-bubble">
            {failed ? (
              <p>
                <CircleAlert size={13} aria-hidden /> {m.status === "cancelled" ? t("Parei a pedido seu.") : t("Não consegui terminar: {why}", { why: why || t("erro desconhecido") })}
              </p>
            ) : (
              <p>{m.text}</p>
            )}
            {failed && last && asked && (
              <button className="link-btn" onClick={() => ask(resumeText(asked))} title={t("Manda o mesmo pedido de novo; o time continua com a memória desta conversa")}>
                <RotateCw size={12} aria-hidden /> {t("Continuar de onde parou")}
              </button>
            )}
          </div>
          {meta}
          {changesBar}
          {receipt}
          {last && <Decide last={m} git={git} lead={lead} ask={ask} />}
        </div>
      </div>
    </>
  );
}

function LiveTurn({ members, pending }: { members: SquadMember[]; pending: string[] }) {
  const log = useRun((s) => s.events);
  const status = useRun((s) => s.nodeStatus);
  const agents = useMemo(() => new Set(members.map((x) => x.nodeId)), [members]);
  const said = useMemo(() => groupMessages(eventList(log), agents, agents), [log, agents]);
  const working = members.filter((m) => status[m.nodeId] === "running");
  return (
    <>
      {said.map((g) => (
        <AgentSays key={g.key} m={g} members={members} />
      ))}
      {pending.map((text, i) => (
        <YouSay key={`p${i}`} text={text} sending />
      ))}
      <div className="gc-working" aria-live="polite">
        <span className="live-dot" aria-hidden />
        {working.length ? working.map((m) => m.name).join(", ") + " " + t("trabalhando…") : t("Começando…")}
      </div>
      <Asks />
    </>
  );
}

const EXAMPLES = [t("Explique como este projeto está organizado"), t("Faça a próxima etapa do plano"), t("Revise o que mudou desde o último commit")];

/** Os comandos da Conversa (não vão para os agentes). */
const COMMANDS: Array<{ cmd: string; hint: string; arg?: true }> = [
  { cmd: "/regra", hint: t("anota uma regra que o time segue"), arg: true },
  { cmd: "/para", hint: t("para o que o time está fazendo") },
  { cmd: "/nova", hint: t("começa outra conversa") },
  { cmd: "/fundo", hint: t("manda um pedido para o segundo plano, numa cópia própria"), arg: true },
  { cmd: "/ajuda", hint: t("o que dá para escrever aqui") },
];

interface Suggestion {
  key: string;
  icon: ReactNode;
  label: string;
  sub?: string;
  /** O texto da mensagem depois de escolher. */
  text: string;
}

/** Arquivos do projeto que combinam com o que veio depois do "@" (espera você parar de digitar um instante). */
function useFileHits(projectId: string, query: string | null): string[] {
  const [hits, setHits] = useState<string[]>([]);
  useEffect(() => {
    if (query === null || query === "") return setHits([]);
    let alive = true;
    const timer = setTimeout(() => {
      bridge.projects
        .files(projectId, query)
        .then((f) => alive && setHits(f.slice(0, 8)))
        .catch(() => alive && setHits([]));
    }, 120);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [projectId, query]);
  return hits;
}

/** O que sugerir para o que está sendo digitado no fim da mensagem: comandos, gente do time ou arquivos. */
function useSuggestions(text: string, projectId: string, members: SquadMember[], lead: SquadMember): Suggestion[] {
  const typing = typingAt(text);
  const files = useFileHits(projectId, typing?.kind === "mention" ? typing.query : null);
  if (!typing) return [];
  if (typing.kind === "command") {
    return COMMANDS.filter((c) => c.cmd.slice(1).startsWith(typing.query)).map((c) => ({
      key: c.cmd,
      icon: <Terminal size={14} aria-hidden />,
      label: c.cmd,
      sub: c.hint,
      text: c.arg ? `${c.cmd} ` : c.cmd,
    }));
  }
  const people = typing.atStart
    ? mentionSuggestions(`@${typing.query}`, members).map((m) => ({
        key: m.key,
        icon: <AgentAvatar icon={m.icon} size={16} still />,
        label: m.name,
        sub: m.key === lead.key ? t("conversa com você") : m.about,
        text: `@${m.name} `,
      }))
    : [];
  const before = text.slice(0, typing.start);
  return [
    ...people,
    ...files.map((f) => ({ key: `f:${f}`, icon: <FileCode size={14} aria-hidden />, label: f, text: `${before}@${f} ` })),
  ];
}

function GroupChat({ project, squad, speaking, labels, rules, git }: { project: Project; squad: Squad; speaking: SquadMember; labels: Record<string, string>; rules: ReturnType<typeof useRules>; git: boolean }) {
  const members = squad.members;
  const conversations = useChat((s) => s.conversations);
  const current = useChat((s) => s.current);
  const messages = useChat((s) => s.messages);
  const busy = useChat((s) => s.busy);
  const select = useChat((s) => s.select);
  const send = useChat((s) => s.send);
  const cancel = useChat((s) => s.cancel);
  const notify = useUi((s) => s.notify);
  const [text, setText] = useState("");
  const sessionTab = useUi((s) => s.sessionTab);
  const split = useUi((s) => s.sessionSplit);
  // Os botões do topo abrem a aba ao lado da conversa (tela dividida); clicar de novo fecha.
  const side = (tab: SessionTab) => (split && sessionTab === tab ? useUi.getState().setSessionTab("chat", false) : useUi.getState().setSessionTab(tab, true));
  const endRef = useRef<HTMLDivElement>(null);
  const liveLen = useRun((s) => s.events.size);
  const closed = current !== null && current.state !== "active";
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const unfinished = !busy && !closed && messages.at(-1)?.role === "user" ? messages.at(-1)! : null;
  const background = conversations.filter((c) => c.id !== current?.id && c.branch && c.state === "active");
  const model = () => loadPref("malha.model").trim() || undefined;
  const cost = useMemo(() => conversationCost(messages), [messages]);
  const tip = useMemo(() => (busy ? null : economyTip(messages, loadPref("malha.model"))), [messages, busy]);
  // Um pedido que a própria tela monta (continuar, revisar, consertar): como se você tivesse escrito.
  const ask: Ask = (v, to) => {
    if (busy || closed) return;
    const only = to && to.key !== squad.lead.key ? validateGraph(squadGraph(project, squad, { to })) : undefined;
    void send(to ? `@${to.name} ${v}` : v, model(), [], only);
  };
  const others = members.filter((m) => m.key !== squad.lead.key).map((m) => m.name);
  // O que você mandou enquanto o time trabalha e ainda não chegou a quem devia.
  const [pending, setPending] = usePendingNotes(busy ? current?.id : undefined);
  const attach = useAttachments();
  const suggestions = useSuggestions(text, project.id, members, squad.lead);
  const [pick, setPick] = useState(0);
  // Esc fecha as sugestões até o texto mudar.
  const [dismissed, setDismissed] = useState<string | null>(null);
  const showSuggestions = suggestions.length > 0 && dismissed !== text;
  useEffect(() => setPick(0), [text]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length, busy, liveLen]);

  const submit = async (raw = text) => {
    const v = raw.trim();
    if (!v) return;
    // Comandos do time: não vão para os agentes.
    const rule = /^\/regra\s+(.+)$/is.exec(v);
    if (rule) {
      try {
        await rules.add(rule[1]!.trim());
        setText("");
        notify({ kind: "info", text: t("Regra anotada: o time segue a partir do próximo pedido.") });
      } catch (err) {
        notify({ kind: "error", text: errorText(err) });
      }
      return;
    }
    if (/^\/para\b/i.test(v)) {
      setText("");
      if (busy) await cancel();
      return;
    }
    if (/^\/nova\b/i.test(v)) {
      if (busy) return notify({ kind: "error", text: t("Espere o pedido em andamento terminar (ou use /para) para começar outra conversa.") });
      setText("");
      return void select(null);
    }
    if (/^\/ajuda\b/i.test(v)) {
      setText("");
      return notify({
        kind: "info",
        text: t("/regra texto anota uma regra · /para para o time · /nova começa outra conversa · /fundo pedido trabalha em segundo plano · @nome fala com alguém do time · @arquivo cita um arquivo · Ctrl+V cola um print"),
      });
    }
    const bg = /^\/fundo\s+(.+)$/is.exec(v);
    if (bg) {
      if (!git) return notify({ kind: "error", text: t("O segundo plano precisa de um repositório git: o pedido trabalha numa cópia própria (worktree).") });
      const c = await useChat.getState().sendBackground(bg[1]!.trim(), project.repo, model());
      if (c) {
        setText("");
        notify({ kind: "info", text: t("Mandei para o segundo plano: “{title}”. Ele trabalha numa cópia própria; o entalhe mostra o andamento e a conversa aparece aqui em cima quando terminar.", { title: c.title }) });
      }
      return;
    }
    if (v.startsWith("/")) return notify({ kind: "error", text: t("Comando desconhecido. Use /ajuda para ver os comandos.") });
    if (closed) return;
    // "@nome": a mensagem é para aquele agente do time.
    const mention = mentionOf(v, members);
    if (mention && "unknown" in mention) {
      return notify({ kind: "error", text: t("Ninguém no time se chama “{name}”. No time: {list}.", { name: mention.unknown, list: members.map((m) => m.name).join(", ") }) });
    }
    const to = mention?.member;
    const body = mention ? mention.rest : v;
    if (to && !body) return notify({ kind: "error", text: t("Escreva a mensagem depois do nome. Ex.: @{name} confira isso", { name: to.name }) });
    // Trabalhando: a mensagem chega a quem está falando com você no próximo passo, sem parar o que ele faz; para
    // outro do time, fica esperando ele ser chamado.
    if (busy) {
      if (!current) return;
      if (attach.files.length) return notify({ kind: "error", text: t("Anexos vão num pedido novo: espere este terminar ou mande só o texto.") });
      try {
        setPending(await bridge.chat.note(current.id, (to ?? speaking).nodeId, body));
        setText("");
      } catch (err) {
        notify({ kind: "error", text: errorText(err) });
      }
      return;
    }
    const only = to && to.key !== squad.lead.key ? validateGraph(squadGraph(project, squad, { to })) : undefined;
    if (await send(v, model(), attach.files, only)) {
      setText("");
      attach.clear();
    }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (showSuggestions) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const n = suggestions.length;
        setPick((i) => (i + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        setText(suggestions[pick]?.text ?? text);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setDismissed(text);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  };

  return (
    <section className="team-chat" aria-label={t("Conversa")}>
      <header className="team-chat-head">
        <MessagesSquare size={15} aria-hidden />
        {conversations.length > 0 ? (
          <select className="chat-select" value={current?.id ?? ""} onChange={(e) => void select(e.target.value || null)} disabled={busy} aria-label={t("Conversa")}>
            <option value="">{t("Nova conversa…")}</option>
            {conversations.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
                {c.state !== "active" ? ` (${c.state === "integrated" ? t("integrada") : t("descartada")})` : ""}
              </option>
            ))}
          </select>
        ) : (
          <strong>{t("Conversa com o time")}</strong>
        )}
        <span className="spacer" />
        {current && cost.replies > 0 && (
          <span className="gc-cost" title={t("O que esta conversa já gastou em {n} resposta(s)", { n: cost.replies })}>
            {cost.usd > 0 ? usd(cost.usd) : t("na assinatura")}
            {cost.tokens > 0 && ` · ${t("{n} tokens", { n: compact(cost.tokens) })}`}
          </span>
        )}
        <span className="team-where" title={current?.branch ? t("Esta conversa trabalha numa cópia própria (worktree), porque outra execução já usava a pasta.") : t("O time trabalha direto na pasta do projeto; cada pedido tem um ponto de restauração para desfazer.")}>
          <FolderOpen size={13} aria-hidden /> <code>{project.repo}{current?.branch ? ` · ${current.branch}` : ""}</code>
        </span>
        <button className={`icon-btn${split && sessionTab === "app" ? " on" : ""}`} onClick={() => side("app")} title={t("Rodar o app do projeto e ver os logs")} aria-label={t("App")} aria-pressed={split && sessionTab === "app"}>
          <Play size={15} />
        </button>
        <button className={`icon-btn${split && sessionTab === "terminal" ? " on" : ""}`} onClick={() => side("terminal")} title={t("Terminal na pasta do projeto")} aria-label={t("Terminal")} aria-pressed={split && sessionTab === "terminal"}>
          <SquareTerminal size={15} />
        </button>
        <BrowserButton />
        <button className="icon-btn" onClick={() => void bridge.console.openEditor(project.id).catch((err) => notify({ kind: "error", text: errorText(err) }))} title={t("Abrir o projeto no VS Code")} aria-label={t("Abrir no VS Code")}>
          <Code2 size={15} />
        </button>
        {current && (
          <button className="icon-btn" disabled={busy} onClick={() => void select(null)} title={t("Começar outra conversa")} aria-label={t("Nova conversa")}>
            <Plus size={16} />
          </button>
        )}
      </header>

      {background.length > 0 && (
        <div className="gc-background" aria-label={t("Em segundo plano")}>
          <span className="team-label">{t("Em segundo plano")}</span>
          {background.map((c) => (
            <button key={c.id} className="link-btn" disabled={busy || c.busy} onClick={() => void select(c.id)} title={c.busy ? t("Trabalhando numa cópia própria (branch {branch})", { branch: c.branch ?? "" }) : t("Terminou: abra para ver e decidir")}>
              {c.busy ? <span className="live-dot" aria-hidden /> : <Check size={12} aria-hidden />} {c.title}
              <span className="muted">{c.busy ? t("trabalhando…") : t("pronto: abrir")}</span>
            </button>
          ))}
        </div>
      )}

      <div className="team-log" role="log">
        {messages.length === 0 && !busy && (
          <div className="gc-empty">
            <strong>{t("Peça como você pediria ao Claude.")}</strong>
            <p className="muted">
              {others.length
                ? t("{lead} conversa com você e chama {others} quando vale a pena. Para falar direto com alguém, comece com @nome. Você pode escrever enquanto ele trabalha. Tudo acontece em {repo}.", { lead: squad.lead.name, others: others.join(", "), repo: project.repo })
                : t("{lead} conversa com você. Você pode escrever enquanto ele trabalha. Tudo acontece em {repo}.", { lead: squad.lead.name, repo: project.repo })}
            </p>
            <div className="gc-examples">
              {EXAMPLES.map((ex) => (
                <button key={ex} onClick={() => setText(ex)}>
                  {ex}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m) =>
          m.role === "user" ? (
            <div key={m.seq} className="gc-msg role-you">
              <div className="gc-body">
                <div className="gc-head">
                  <strong>{t("Você")}</strong>
                </div>
                <div className="gc-bubble">{m.text}</div>
                {m.attachments?.length ? <FileList files={m.attachments} compact /> : null}
                {m === lastUser && current && <RuleOffer id={`${current.id}.${m.seq}`} text={m.text} rules={rules} />}
              </div>
            </div>
          ) : (
            <MalhaSays key={m.seq} m={m} members={members} labels={labels} last={m === lastAssistant && !busy} git={git} asked={askedBefore(messages, m)} ask={ask} lead={squad.lead.name} />
          ),
        )}
        {unfinished && (
          <div className="gc-decide">
            <span className="muted">{t("Este pedido não terminou: o app fechou antes da resposta.")}</span>
            <div className="row">
              <button className="primary" onClick={() => ask(resumeText(unfinished.text))}>
                <RotateCw size={13} aria-hidden /> {t("Continuar de onde parou")}
              </button>
            </div>
          </div>
        )}
        {tip && current && <TipLine key={`${current.id}.${tip.id}`} id={`${current.id}.${tip.id}`} tip={tip} />}
        {busy && <LiveTurn members={members} pending={pending[speaking.nodeId] ?? []} />}
        <div ref={endRef} />
      </div>

      {closed ? (
        <p className="note team-closed">{current?.state === "integrated" ? t("Esta conversa foi integrada. Comece outra com o +.") : t("Esta conversa foi descartada. Comece outra com o +.")}</p>
      ) : (
        <div className={`team-composer attach-zone${attach.dragging ? " is-dragging" : ""}`} {...attach.dropProps}>
          <div className="team-input">
            {attach.files.length > 0 && <AttachmentChips files={attach.files} onRemove={attach.remove} />}
            {showSuggestions && (
              <div className="team-mentions" role="listbox" aria-label={t("Sugestões")}>
                {suggestions.map((item, i) => (
                  <button key={item.key} role="option" aria-selected={i === pick} className={i === pick ? "on" : undefined} onMouseDown={(e) => e.preventDefault()} onClick={() => setText(item.text)}>
                    {item.icon} <span className="team-mention-label">{item.label}</span>
                    {item.sub && <span className="muted">{item.sub}</span>}
                  </button>
                ))}
              </div>
            )}
            <textarea
              rows={2}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={onKey}
              onPaste={attach.onPaste}
              placeholder={busy ? t("Fale com {name} enquanto ele trabalha… (Enter envia) · @nome para outro", { name: speaking.name }) : t("Peça o que precisa… (Enter envia) · @nome ou @arquivo · / para comandos · Ctrl+V cola um print")}
              aria-label={t("Mensagem")}
            />
          </div>
          <div className="team-composer-actions">
            <AttachButton onClick={attach.pick} label="" />
            <button className="primary" disabled={!text.trim()} onClick={() => void submit()}>
              <Send size={14} aria-hidden /> {t("Enviar")}
            </button>
            {busy && (
              <button className="danger" onClick={() => void cancel()} title={t("Para o time")}>
                <Square size={12} fill="currentColor" aria-hidden /> {t("Parar")}
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/** Abre e fecha o navegador embutido ao lado da conversa. */
function BrowserButton() {
  const open = useUi((s) => s.sessionSplit && s.sessionTab === "browser");
  return (
    <button className={`icon-btn${open ? " on" : ""}`} onClick={() => useUi.getState().setBrowserOpen(!open)} title={t("Navegador: o mesmo que o time usa, com os seus logins")} aria-label={t("Navegador")} aria-pressed={open}>
      <Globe size={15} />
    </button>
  );
}

/** A aba Mudanças: o que cada pedido desta sessão mudou, com o diff e o desfazer de cada um. */
function SessionChanges() {
  const messages = useChat((s) => s.messages);
  const current = useChat((s) => s.current);
  const replies = messages.filter((m) => m.role === "assistant" && m.runId);
  return (
    <section className="sess-page" aria-label={t("Mudanças")}>
      <header className="sess-page-head">
        <FileCode size={15} aria-hidden />
        <strong>{t("Mudanças desta sessão")}</strong>
        {current?.branch && (
          <span className="muted">
            · {t("na branch {branch}", { branch: current.branch })}
          </span>
        )}
      </header>
      {!replies.length ? (
        <p className="team-hint">{t("Nenhum pedido ainda. Cada pedido que mudar arquivos aparece aqui, com o diff e o botão de desfazer.")}</p>
      ) : (
        <ol className="sess-changes">
          {[...replies].reverse().map((m) => (
            <li key={m.seq}>
              <p className="sess-asked">{askedBefore(messages, m) ?? t("Pedido")}</p>
              <RequestChangesBar runId={m.runId!} />
              {m.status === "failed" && <span className="muted">{t("este pedido falhou")}</span>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function usePendingNotes(conversationId: string | undefined) {
  const [pending, setPending] = useState<Record<string, string[]>>({});
  const tick = useRun((s) => s.events.size);
  useEffect(() => {
    if (!conversationId) return setPending({});
    let alive = true;
    bridge.chat
      .notes(conversationId)
      .then((p) => alive && setPending(p))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [conversationId, tick]);
  return [pending, setPending] as const;
}

function WorkingNow({ members, speaking, live }: { members: SquadMember[]; speaking: SquadMember; live: boolean }) {
  const status = useRun((s) => s.nodeStatus);
  const tail = useRun((s) => s.tail);
  const conversationId = useChat((s) => s.current?.id);
  const [pending] = usePendingNotes(conversationId);
  return (
    <aside className="team-work" aria-label={t("Trabalhando agora")}>
      <span className="team-label">{t("Trabalhando agora")}</span>
      {members.map((m) => {
        const st = live ? status[m.nodeId] : undefined;
        const lines = live ? (tail[m.nodeId] ?? []).slice(-6) : [];
        return (
          <div key={m.nodeId} className={`team-card role-${m.role}${st === "running" ? " busy" : ""}`}>
            <div className="team-card-head">
              <AgentAvatar icon={m.icon} size={20} still />
              <strong title={m.name}>{m.name}</strong>
              <span className="team-card-state">{st === "running" ? t("trabalhando") : st === "ok" ? t("entregou") : st === "failed" ? t("falhou") : t("livre")}</span>
            </div>
            <ul className="team-steps">
              {lines.length === 0 ? (
                <li className="muted">{st === "running" ? t("começando…") : t("nada agora")}</li>
              ) : (
                lines.map((l, i) => (
                  <li key={i} className={l.kind === "tool" ? "tool" : ""}>
                    {l.text}
                  </li>
                ))
              )}
            </ul>
            {m.key !== speaking.key && (pending[m.nodeId] ?? []).map((n, i) => (
              <p key={i} className="team-pending" title={t("Chega na próxima vez que ele for chamado")}>
                {t("recado na fila: {text}", { text: n })}
              </p>
            ))}
          </div>
        );
      })}
      <p className="team-hint">{t("Para falar com alguém do time, escreva @nome na conversa. Quem está trabalhando recebe no próximo passo; os outros, quando forem chamados.")}</p>
    </aside>
  );
}

// ── A tela ───────────────────────────────────────────────────────────────

export function TeamView() {
  const projects = useProjects((s) => s.list);
  const currentId = useProjects((s) => s.currentId);
  const loaded = useProjects((s) => s.loaded);
  const agents = useAgents((s) => s.agents);
  const project = projects.find((p) => p.id === currentId) ?? projects[0] ?? null;

  useEffect(() => {
    void useProjects.getState().load();
    void useAgents.getState().load();
  }, []);
  // Sem projeto escolhido na barra lateral: a Conversa abre no primeiro.
  useEffect(() => {
    if (loaded && !currentId && projects[0]) useProjects.getState().select(projects[0].id);
  }, [loaded, currentId, projects]);

  if (!project) {
    return (
      <main className="page team-empty-page">
        <QuickStart />
      </main>
    );
  }
  return <TeamProject key={project.id} project={project} projects={projects} agents={agents} />;
}

/** Primeiro uso em dois minutos: a IA configurada e a pasta da aplicação. O projeto nasce com o nome da pasta e a
 *  Conversa abre nele, com os exemplos de pedido. O resto (memória, time, regras) fica para quando fizer falta. */
function QuickStart() {
  const settings = useSettings((s) => s.settings);
  const error = useProjects((s) => s.error);
  const [busy, setBusy] = useState(false);
  const aiReady = !settings || settings.provider === "claude-code" || (settings.provider === "compat" ? settings.compat?.hasKey === true : settings.hasApiKey);
  const pick = async () => {
    const dir = await bridge.pickDirectory();
    if (!dir) return;
    setBusy(true);
    const p = await useProjects.getState().save({ name: baseName(dir), repo: dir, icon: COSMOS_KEYS[Math.floor(Math.random() * COSMOS_KEYS.length)]! });
    setBusy(false);
    if (p) useProjects.getState().select(p.id);
  };
  return (
    <div className="gc-empty quick-start">
      <strong>{t("Comece em dois minutos")}</strong>
      <p className="muted">{t("Escolha a pasta da sua aplicação e converse com o time. Ele lê, muda e testa o código ali.")}</p>
      <ol className="quick-steps">
        <li className={aiReady ? "done" : ""}>
          <span className="quick-n">{aiReady ? <Check size={13} /> : "1"}</span>
          <span className="quick-text">{aiReady ? t("A IA está pronta") : t("Conecte a IA: sua chave da Anthropic ou o login do Claude Code")}</span>
          {!aiReady && (
            <button className="link-btn" onClick={() => useUi.getState().setSettings(true)}>
              {t("Abrir configurações")}
            </button>
          )}
        </li>
        <li>
          <span className="quick-n">2</span>
          <span className="quick-text">{t("Escolha a pasta da aplicação (o nome do projeto vem dela)")}</span>
        </li>
        <li>
          <span className="quick-n">3</span>
          <span className="quick-text">{t("Peça o que quiser, como numa conversa")}</span>
        </li>
      </ol>
      {error && <p className="field-error">{error}</p>}
      <div className="quick-actions">
        <button className="primary" disabled={busy} onClick={() => void pick()}>
          <FolderOpen size={14} /> {busy ? t("Criando…") : t("Escolher a pasta")}
        </button>
        <button className="link-btn" onClick={() => useUi.getState().setView("projects")}>
          {t("Criar com mais detalhes")}
        </button>
      </div>
    </div>
  );
}

/** Quem está falando com você agora: o primeiro do time que começou fora de uma chamada (o líder ou o "@nome"). */
function useSpeaking(squad: Squad): SquadMember {
  const busy = useChat((s) => s.busy);
  const log = useRun((s) => s.events);
  return useMemo(() => {
    if (busy) {
      for (const e of eventList(log)) {
        if (e.type !== "node.started" || e.branch) continue;
        const m = squad.members.find((x) => x.nodeId === e.nodeId);
        if (m) return m;
      }
    }
    return squad.lead;
  }, [busy, log, squad]);
}

function TeamProject({ project, projects, agents }: { project: Project; projects: Project[]; agents: AgentProfile[] }) {
  const git = useProjects((s) => s.status[project.id]?.git);
  const squad = useMemo(() => squadOf(project, agents), [project, agents]);
  const members = squad.members;
  const validation = useMemo(() => validateGraph(squadGraph(project, squad)), [project, squad]);
  // Os papéis do Malha sempre têm nome: conversas antigas podem ter um que não está mais no time.
  const labels = useMemo(
    () => ({ chat: t("Conversa"), ...Object.fromEntries(SQUAD_ROLES.map((r) => [r, builtinMember(r).name])), ...Object.fromEntries(members.map((m) => [m.nodeId, m.name])) }),
    [members],
  );
  const speaking = useSpeaking(squad);
  const rules = useRules(project);
  const busy = useChat((s) => s.busy);
  const nodeStatus = useRun((s) => s.nodeStatus);
  const tail = useRun((s) => s.tail);

  useEffect(() => void useProjects.getState().loadStatus(project.id), [project.id, project.repo]);
  useEffect(() => useChat.getState().setChecks(project.checks ?? []), [project.checks]);
  useEffect(() => {
    if (git === undefined) return; // espera saber se é git: isolar só funciona em repositório
    void useChat.getState().open(squadGraphId(project.id), { source: () => validation, autoStart: { cwd: project.repo, isolate: git ? "auto" : false } });
  }, [project.id, project.repo, git, validation]);

  // O navegador abre sozinho (ao lado da conversa) quando um agente começa a usá-lo: você vê o que ele faz.
  const tab = useUi((s) => s.sessionTab);
  const split = useUi((s) => s.sessionSplit);
  const browserAgent = useBrowserState().agent;
  useEffect(() => {
    if (browserAgent) useUi.getState().setBrowserOpen(true);
  }, [browserAgent]);

  // O que cada um está fazendo agora, numa frase (a última linha do andamento dele).
  const status = Object.fromEntries(
    members.map((m) => [m.nodeId, busy && nodeStatus[m.nodeId] === "running" ? (tail[m.nodeId]?.at(-1)?.text ?? t("trabalhando…")) : undefined]),
  );
  // O terminal e o app mandam o que apareceu para quem conversa com você.
  const ask = (text: string) => {
    const chat = useChat.getState();
    if (chat.busy || (chat.current && chat.current.state !== "active")) return;
    void chat.send(text, loadPref("malha.model").trim() || undefined);
    if (!useUi.getState().sessionSplit) useUi.getState().setSessionTab("chat");
  };
  const closed = useChat((s) => s.current !== null && s.current.state !== "active");
  const pane = (which: SessionTab) =>
    which === "chat" ? (
      <GroupChat project={project} squad={squad} speaking={speaking} labels={labels} rules={rules} git={git === true} />
    ) : which === "terminal" || which === "app" ? (
      <ProjectConsole project={project} tab={which} setTab={(x) => useUi.getState().setSessionTab(x)} onClose={() => useUi.getState().setSessionTab("chat", false)} lead={squad.lead.name} ask={ask} busy={busy || closed} pane />
    ) : which === "browser" ? (
      <BrowserPanel onClose={() => useUi.getState().setBrowserOpen(false)} />
    ) : which === "changes" ? (
      <SessionChanges />
    ) : (
      <div className="sess-team">
        <TeamSide project={project} squad={squad} agents={agents} status={status} rules={rules} busy={busy} />
      </div>
    );
  // Dividida: a Conversa à esquerda e a aba à direita. Só a Conversa: com quem está trabalhando ao lado.
  const left = split || tab === "chat" ? pane("chat") : pane(tab);
  const right = split && tab !== "chat" ? pane(tab) : split || tab === "chat" ? <WorkingNow members={members} speaking={speaking} live={busy} /> : null;
  const layout = split && tab !== "chat" ? "split" : right ? "with-work" : "single";

  return (
    <ChatLabels.Provider value={labels}>
      <main className="team-view sess-shell">
        <SessionRail projects={projects} current={project} agents={agents} />
        <div className="sess-main">
          <SessionTabs project={project} browserBusy={!!browserAgent} />
          {!validation.ok && <p className="field-error team-problem">{t("O time deste projeto tem um problema: {issue}", { issue: validation.issues[0] ?? "" })}</p>}
          <div className={`sess-panes ${layout}`}>
            {left}
            {right}
          </div>
        </div>
      </main>
    </ChatLabels.Provider>
  );
}

/** O pedido (a mensagem sua) logo antes de uma resposta. */
function askedBefore(messages: ChatMessage[], reply: ChatMessage): string | undefined {
  const i = messages.indexOf(reply);
  for (let k = i - 1; k >= 0; k--) if (messages[k]!.role === "user") return messages[k]!.text;
  return undefined;
}
