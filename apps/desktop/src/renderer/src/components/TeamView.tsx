import {
  ArrowUp,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleDashed,
  CornerDownRight,
  Eye,
  Code2,
  Crown,
  FileCode,
  FolderOpen,
  Globe,
  Lightbulb,
  GitCommitHorizontal,
  GitPullRequest,
  ListChecks,
  Lock,
  MessageSquare,
  MessagesSquare,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Send,
  Square,
  SquareTerminal,
  Terminal,
  Undo2,
  Upload,
  Users,
  Wrench,
  X,
} from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { AgentProfile } from "@malha/conversation";
import type { RunEvent } from "@malha/engine/types";
import {
  RECEIPT_CHECK_KINDS,
  TEAM_MAX_MEMBERS,
  type ChatMessage,
  type PrStatus,
  type Project,
  type ProjectCheck,
  type ProjectWork,
  type ReceiptCheck,
  type ReceiptCheckKind,
  type RequestChanges,
  type RequestReceipt,
  type SessionChanges as SessionChangesInfo,
} from "../../../shared/api";
import { fenceExternal } from "../../../shared/fence";
import { lessonKey, type Lesson } from "../../../shared/lessons";
import simbolo from "../assets/malha-simbolo.svg";
import { bridge } from "../lib/bridge";
import { validateGraph } from "../lib/validate";
import { groupMessages, type GroupMessage } from "../lib/groupChat";
import { intlLocale, t } from "../lib/i18n";
import { loadPref, savePref } from "../lib/prefs";
import { bigChange, checkDetail, checkTrend, receiptCheckLabel, resumeText, ruleFromCorrection } from "../lib/receipt";
import { formatDuration } from "../lib/report";
import { eventList } from "../lib/runview";
import { stepLabel, stepLines, type StepKind } from "../lib/steps";
import { fioSteps, stepTime, type FioStep } from "../lib/fio";
import {
  agentMember,
  builtinMember,
  LESSONS_HEADING,
  mentionOf,
  mentionSuggestions,
  readRules,
  SQUAD_ROLES,
  TEAM_ROLES,
  squadGraph,
  squadGraphId,
  squadOf,
  teamCandidates,
  teamLessonLines,
  teamOf,
  typingAt,
  writeRules,
  workOf,
  writeSection,
  type Squad,
  type SquadMember,
  type SquadRole,
} from "../lib/squad";
import { tokensText } from "../lib/tokens";
import { compact } from "../lib/usageView";
import { conversationCost, economyTip, type EconomyTip } from "../lib/costTips";
import { errorText } from "../lib/errors";
import { lruGet } from "../lib/lru";
import { useAgents } from "../state/agents";
import { useChat } from "../state/chat";
import { useProjects } from "../state/projects";
import { useSettings } from "../state/settings";
import { CodeWorkspace, useCodeView } from "./CodeWorkspace";
import { useDrafts } from "../state/drafts";
import { useRun } from "../state/run";
import { useLayout } from "../state/layout";
import { useDraft } from "../state/draft";
import { useUi, type WorkTab } from "../state/ui";
import { Asks, ChatLabels } from "./ChatAsks";
import { AnsweredQuestions } from "./QuestionCard";
import { FallbackBanner, FallbackCard, FallbackNotice } from "./Fallback";
import { HandoffsCard, TeamPanel } from "./Handoffs";
import { AgentAvatar } from "./AgentAvatar";
import { AttachButton, AttachmentChips, FileList, useAttachments } from "./Files";
import { ChangesView, type DiffReview } from "./ChangesView";
import { reviewMessage, type DiffComment } from "../lib/diffComments";
import { useDiffComments } from "../state/diffComments";
import { Markdown } from "./Markdown";
import { ProjectConsole, type ConsoleTab } from "./ProjectConsole";
import { addProject, WorkTabs } from "./Sessions";
import { FirstUse } from "./Home";
import { Splitter } from "./Shell";
import { BrowserPanel, useBrowserState } from "./BrowserPanel";
import { SecurityPanel } from "./SecurityPanel";
import { Segmented, Toggle } from "./controls";
import { TrafficPanel } from "./TrafficPanel";
import { EditorPanel } from "./EditorPanel";
import { ConflictsView, useConflictsOf } from "./ConflictsView";
import { ReviewPanel, ReviewPickDialog } from "./ReviewView";
import { parseReviewBlocks, stripReviewBlocks, type ReviewTarget } from "../../../shared/review";

// Conversa: a tela principal do Malha. Um projeto por aba; em cada um, você pede como pediria ao Claude e o time
// trabalha à vista: um agente conversa com você (o Dev, por padrão) e chama os outros do time quando vale a pena; com
// "@nome", a mensagem vai direto para outro. No fim, você decide se leva para o projeto.

const usd = (n: number) => t("US$ {value}", { value: n < 0.01 && n > 0 ? n.toFixed(4) : n.toFixed(2) });

// Eventos das respostas já gravadas: buscados uma vez por resposta, e só as últimas ficam em memória (cada resposta
// traz os pedidos e diffs de todas as etapas; uma conversa longa encheria a memória da janela).
const eventCache = new Map<string, Promise<RunEvent[]>>();
function useRunEvents(runId: string | undefined): readonly RunEvent[] | null {
  const [events, setEvents] = useState<readonly RunEvent[] | null>(null);
  useEffect(() => {
    if (!runId) return;
    let alive = true;
    const p = lruGet(eventCache, runId, 60, () => bridge.history.events(runId).catch(() => [] as RunEvent[]));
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
  // O mesmo objeto enquanto o texto não muda: a lista de mensagens só se redesenha quando precisa.
  const id = project.id;
  return useMemo(() => {
    const rules = md === null ? [] : readRules(md);
    const save = async (next: string[]) => {
      const base = md ?? (await bridge.projects.instructions(id)).text;
      const r = await bridge.projects.setInstructions(id, writeRules(base, next));
      setMd(r.text);
    };
    /** Troca a seção de lições do CLAUDE.md por estas linhas. */
    const writeLessons = async (lines: string[]) => {
      const base = md ?? (await bridge.projects.instructions(id)).text;
      const r = await bridge.projects.setInstructions(id, writeSection(base, LESSONS_HEADING, lines));
      setMd(r.text);
    };
    return { rules, loaded: md !== null, add: (rule: string) => save([...rules, rule]), remove: (i: number) => save(rules.filter((_, k) => k !== i)), writeLessons };
  }, [md, id]);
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
  const roles = TEAM_ROLES.filter((r) => !keys.has(r));
  const candidates = teamCandidates(project, agents).filter((a) => !keys.has(`agent:${a.id}`));
  const full = squad.members.length >= TEAM_MAX_MEMBERS;
  const save = (members: SquadMember[], lead: SquadMember) => useProjects.getState().setTeam(project.id, teamOf({ members, lead }));
  const add = (key: string) => {
    const a = candidates.find((x) => `agent:${x.id}` === key);
    const m = a ? agentMember(a) : (TEAM_ROLES as readonly string[]).includes(key) ? builtinMember(key as SquadRole) : null;
    if (m) void save([...squad.members, m], squad.lead);
  };
  const lockTitle = busy ? t("Mude o time quando o pedido em andamento terminar") : undefined;
  const distribute = workOf(project).distribute;
  return (
    <aside className="team-side" aria-label={t("Time e regras")}>
      <span className="team-label">{t("Seu time")}</span>
      {squad.members.map((m) => {
        const isLead = m.key === squad.lead.key;
        return (
          <div key={m.key} className={`team-member${m.role ? ` role-${m.role}` : ""}${status[m.nodeId] ? " busy" : ""}${isLead ? " lead" : ""}`}>
            <AgentAvatar icon={m.icon} name={m.name} size={28} working={!!status[m.nodeId]} />
            <span className="team-member-text">
              <strong title={m.name}>
                {m.name}
                {isLead && <Crown size={11} className="team-crown" aria-label={t("conversa com você")} />}
              </strong>
              <span title={isLead ? undefined : m.about}>{status[m.nodeId] ?? (isLead ? t("conversa com você") : m.about)}</span>
              {!isLead && distribute && <WhenToCall project={project} member={m} busy={busy} />}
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
      <TeamConnectors project={project} lead={squad.lead.name} busy={busy} />
      <ChecksSetting project={project} busy={busy} />
    </aside>
  );
}

/** "Quando chamar" um do time: o que a pessoa escreveu; vazio, vale o propósito dele. Salva ao sair do campo. */
function WhenToCall({ project, member, busy }: { project: Project; member: SquadMember; busy: boolean }) {
  const saved = project.work?.when?.[member.key] ?? "";
  const [v, setV] = useState(saved);
  useEffect(() => setV(saved), [saved]);
  const save = () => {
    const text = v.trim();
    if (text === saved) return;
    const when = { ...(project.work?.when ?? {}) };
    if (text) when[member.key] = text;
    else delete when[member.key];
    void useProjects.getState().setWork(project.id, { ...project.work, when });
  };
  return (
    <label className="team-when">
      <span>{t("Quando chamar")}</span>
      <input value={v} disabled={busy} maxLength={300} placeholder={member.about} onChange={(e) => setV(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()} aria-label={t("Quando chamar {name}", { name: member.name })} />
    </label>
  );
}

/** Como o time trabalha: distribuir ou fazer sozinho, perguntar ou Automático, conferir sozinho depois de mudar. */
function TeamWork({ project, squad, busy }: { project: Project; squad: Squad; busy: boolean }) {
  const w = project.work ?? {};
  const lead = squad.lead.name;
  const codex = !!squad.lead.codex || soloTeam();
  const save = (patch: ProjectWork) => void useProjects.getState().setWork(project.id, { ...project.work, ...patch });
  const distribute = (w.mode ?? "distribute") === "distribute";
  const auto = w.permission === "auto";
  return (
    <section className="team-howto" aria-label={t("Como o time trabalha")}>
      <div className="secv-card team-work-card">
        <strong>{t("Como o {name} trabalha", { name: lead })}</strong>
        <Segmented
          label={t("Como o {name} trabalha", { name: lead })}
          value={distribute ? "distribute" : "solo"}
          options={[
            ["distribute", t("Distribui para o time")],
            ["solo", t("Faz sozinho")],
          ]}
          onChange={(mode) => !busy && save({ mode })}
        />
        {distribute ? (
          <ul className="team-work-list">
            <li>{t("Pergunta ou explicação: responde direto, sem chamar ninguém.")}</li>
            <li>{t("Mudança: chama quem combina com cada parte, pelo “quando chamar” de cada um, e mostra cada chamada na conversa.")}</li>
            <li>{t("Se alguém apontar um problema, quem fez corrige.")}</li>
          </ul>
        ) : (
          <p className="team-hint">{t("Faz o trabalho ele mesmo. O time fica a um @nome de distância.")}</p>
        )}
        {distribute && squad.members.length < 2 && <p className="team-hint">{t("Ainda não há ninguém para chamar: adicione agentes ao time.")}</p>}
      </div>
      <div className="secv-card team-work-card">
        <strong>{t("Permissões do {name}", { name: lead })}</strong>
        <span className="field-hint">{t("Vale para ele e para quem ele chamar. Quem só lê continua só lendo.")}</span>
        <Segmented
          label={t("Permissões do {name}", { name: lead })}
          value={auto ? "auto" : "ask"}
          options={[
            ["ask", t("Pergunta antes de comandos")],
            ["auto", t("Automático")],
          ]}
          onChange={(permission) => !busy && save({ permission })}
        />
        {auto ? (
          <>
            <ul className="team-work-list">
              <li>{t("Edita, roda comandos e testes e instala pacotes sem perguntar.")}</li>
              <li>{t("Em projeto com git, cada pedido tem um ponto de volta para desfazer.")}</li>
            </ul>
            <p className="secv-lock">
              <Lock size={13} aria-hidden />
              {t("Continua pedindo: git push, abrir PR, publicar pacotes e editar arquivo fora da pasta do projeto. Ataques do ZAP só pelo botão, com confirmação.")}
            </p>
          </>
        ) : (
          <p className="team-hint">{t("Edita arquivos sozinho e pergunta antes de rodar cada comando.")}</p>
        )}
        {codex && <p className="team-hint">{t("No Codex vale o jeito dele: edita dentro da pasta sem perguntar.")}</p>}
      </div>
      <div className="secv-card team-work-card">
        <strong>{t("Conferir sozinho depois de mudar")}</strong>
        <span className="field-hint">{t("Quando o {name} termina uma mudança, antes de te responder.", { name: lead })}</span>
        <Toggle label={t("SonarQube no que mudou")} hint={t("Bugs, código frágil e falhas novas voltam para quem fez corrigir.")} checked={!!w.sonar} disabled={busy || codex} onChange={(sonar) => save({ sonar })} />
        <Toggle label={t("ZAP, conferência rápida")} hint={t("Sem ataques. Só quando o app está rodando neste computador.")} checked={!!w.zap} disabled={busy || codex} onChange={(zap) => save({ zap })} />
        <p className="team-hint">{codex ? t("O Codex ainda não recebe estas conferências: elas valem com o Claude.") : t("No máximo 2 voltas de correção por pedido. Depois disso ele conta o que sobrou. O resultado também aparece na aba Segurança.")}</p>
      </div>
      <HandoffsCard project={project} squad={squad} busy={busy} solo={codex} />
      <FallbackCard busy={busy} />
    </section>
  );
}

/** O navegador embutido: quem conversa com você pode usar, se você deixar. */
function TeamConnectors({ project, lead, busy }: { project: Project; lead: string; busy: boolean }) {
  const [on, setOn] = useState(() => (project.connectors ?? []).includes("navegador"));
  useEffect(() => setOn((project.connectors ?? []).includes("navegador")), [project.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = () => {
    setOn(!on);
    void useProjects.getState().setConnectors(project.id, on ? [] : ["navegador"]);
  };
  return (
    <>
      <span className="team-label">{t("Navegador")}</span>
      <div className="team-checks">
        <label title={t("O navegador embutido: abre sites, lê, clica e preenche. Você vê ao lado da conversa.")}>
          <input type="checkbox" checked={on} disabled={busy} onChange={toggle} />
          <span>{t("{name} pode usar o navegador", { name: lead })}</span>
        </label>
      </div>
      <p className="team-hint">{t("Ler é livre; clicar e digitar num site pedem sua confirmação.")}</p>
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


/** O pedido de revisão leva o formato da resposta para o Revisor; na conversa, só a primeira frase. */
function shownAsked(text: string): string {
  if (!text.includes("```malha-revisao")) return text;
  const first = (text.split("\n")[0] ?? text).replace(/ A pasta é uma cópia.*$/, "");
  const about = /<pr>\n([\s\S]*?)\n<\/pr>/.exec(text)?.[1] ?? "";
  const name = /^título: (.*)$/m.exec(about)?.[1] ?? /^branch: (.*)$/m.exec(about)?.[1] ?? "";
  return name ? `${first.replace(/\.$/, "")} · ${name}` : first;
}

function YouSay({ text, to, sending }: { text: string; to?: string; sending?: boolean }) {
  return (
    <div className={`gc-msg role-you${sending ? " sending" : ""}`}>
      <div className="gc-body">
        <div className="gc-head">
          <span>{t("Você")}</span>
          {to && <span className="gc-to">{t("recado para {who}", { who: to })}</span>}
          {sending && <span className="gc-to">{t("chega a ele no próximo passo…")}</span>}
        </div>
        <div className="gc-bubble">{shownAsked(text)}</div>
      </div>
    </div>
  );
}

const STEP_ICON: Record<StepKind, typeof Eye> = {
  read: Eye,
  search: Search,
  edit: Pencil,
  create: Plus,
  run: SquareTerminal,
  web: Globe,
  plan: ListChecks,
  call: Users,
  other: Wrench,
};

/** As ferramentas que o agente usou entre duas falas, em linhas curtas ("Leu 3 arquivos", "Rodou pnpm test"); cada
 *  linha abre o que foi feito de fato. Muitas linhas: só as últimas, com um botão para ver o resto. */
function Steps({ steps }: { steps: string[] }) {
  const lines = useMemo(() => stepLines(steps), [steps]);
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const SHOW = 5;
  const hidden = all ? 0 : Math.max(0, lines.length - SHOW);
  return (
    <div className="gc-steps">
      {hidden > 0 && (
        <button className="gc-step more" onClick={() => setAll(true)}>
          <MoreHorizontal size={14} aria-hidden /> {hidden === 1 ? t("mais 1 passo antes") : t("mais {n} passos antes", { n: hidden })}
        </button>
      )}
      {lines.slice(hidden).map((l, j) => {
        const i = j + hidden;
        const Icon = STEP_ICON[l.kind];
        const expanded = open === i;
        return (
          <div key={i} className="gc-step-row">
            <button className="gc-step" onClick={() => setOpen(expanded ? null : i)} aria-expanded={expanded} title={l.raw.at(-1)}>
              <Icon size={14} strokeWidth={1.6} aria-hidden />
              <span className="gc-step-verb">{stepLabel(l)}</span>
              {l.target && <code className="gc-step-target">{l.target}</code>}
              <ChevronRight size={12} className="gc-step-chev" aria-hidden />
            </button>
            {expanded && (
              <ul className="gc-step-raw">
                {l.raw.map((r, k) => (
                  <li key={k}>{r}</li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}

function AgentSays({ m, members }: { m: GroupMessage; members: SquadMember[] }) {
  const me = members.find((x) => x.nodeId === m.nodeId);
  if (m.notice) return <FallbackNotice text={m.notice} />;
  if (m.answered) return <AnsweredQuestions items={m.answered} />;
  if (m.fromYou) return <YouSay text={m.text} to={m.to ? (me?.name ?? m.nodeId) : undefined} />;
  if (m.steps) return <Steps steps={m.steps} />;
  return <AgentBubble m={m} members={members} me={me} />;
}

function AgentBubble({ m, members, me }: { m: GroupMessage; members: SquadMember[]; me: SquadMember | undefined }) {
  const to = m.to === "you" ? t("você") : members.find((x) => x.nodeId === m.to)?.name;
  const [open, setOpen] = useState(false);
  const reviewNotes = m.text.includes("```malha-revisao") ? parseReviewBlocks(m.text).length : 0;
  const text = reviewNotes || m.text.includes("```malha-revisao") ? stripReviewBlocks(m.text) : m.text;
  const long = text.length > 900 || text.split("\n").length > 14;
  return (
    <div className={`gc-msg role-${me?.role ?? "dev"}`}>
      <div className="gc-body">
        <div className="gc-head">
          <AgentAvatar icon={me?.icon ?? ""} name={me?.name ?? m.nodeId} size={18} />
          <strong>{me?.name ?? m.nodeId}</strong>
          {to && <span className="gc-to">{m.call ? t("pede a {who}", { who: to }) : t("para {who}", { who: to })}</span>}
          {m.visit > 1 && !m.live && <span className="gc-to">{t("{n}ª vez", { n: m.visit })}</span>}
        </div>
        <div className={`gc-bubble${long && !open ? " clamped" : ""}`}>
          {m.failed ? <p className="field-error">{m.failed}</p> : text ? <Markdown text={text} /> : <p className="muted">{t("(sem texto)")}</p>}
        </div>
        {long && (
          <button className="link-btn" onClick={() => setOpen((o) => !o)}>
            {open ? t("mostrar menos") : t("ver tudo")}
          </button>
        )}
        {m.review && <span className={`gc-stamp ${m.review.approved ? "ok" : "bad"}`}>{m.review.approved ? (m.review.round ? t("aprovado · depois de {n} volta(s)", { n: m.review.round }) : t("aprovado de primeira")) : t("reprovado · {n}ª volta para corrigir", { n: m.review.round })}</span>}
        {reviewNotes > 0 && (
          <button className="link-btn gc-meta" onClick={() => useUi.getState().setSessionTab("code")}>
            {reviewNotes === 1 ? t("1 comentário nas linhas do diff · ver na aba Código") : t("{n} comentários nas linhas do diff · ver na aba Código", { n: reviewNotes })}
          </button>
        )}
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
  if (current.review) {
    const end = () => window.confirm(t("Encerrar a revisão? A cópia do código é apagada; a branch revisada e o PR não mudam.")) && void act("discard");
    return (
      <div className="gc-decide">
        <strong>{t("Revisão")}</strong>
        <span className="muted">{t("Aceite, descarte ou peça correção a cada comentário na aba Código.")}</span>
        <div className="row">
          <button className="primary" onClick={() => useUi.getState().setSessionTab("code", true)}>
            {t("Ver os comentários")}
          </button>
          <button onClick={end}>{t("Encerrar revisão")}</button>
        </div>
      </div>
    );
  }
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
        <button onClick={() => useUi.getState().setSessionTab("code", true)}>{t("Ver o que mudou")}</button>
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
const RequestChangesBar = memo(function RequestChangesBar({ runId, review }: { runId: string; review?: { name: string; ask: (files: string[]) => void } }) {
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
});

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

/** Uma resposta do time: só se redesenha quando ela (ou se é a última) muda. */
const MalhaSays = memo(function MalhaSays({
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
        <div className="gc-body">
          <div className="gc-head">
            <img className="gc-malha-mark" src={simbolo} alt="" width={18} height={18} draggable={false} />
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
});

/** O que você editou à mão no modo Código: vai junto no próximo pedido, para o time não desfazer. */
function MyEdits() {
  const conv = useChat((s) => s.current?.id);
  const mine = useCodeView((s) => (conv ? s.mine[conv] : undefined));
  if (!mine?.length) return null;
  const names = mine.map((p) => p.slice(p.lastIndexOf("/") + 1));
  return (
    <div className="gc-my-edits" role="status">
      <Pencil size={12} aria-hidden />
      <span>{t("Suas edições em {files} vão junto no próximo pedido: o time sabe o que você mudou e não desfaz.", { files: names.slice(0, 4).join(", ") + (names.length > 4 ? "…" : "") })}</span>
    </div>
  );
}

function LiveTurn({ members, pending }: { members: SquadMember[]; pending: string[] }) {
  const log = useRun((s) => s.events);
  const status = useRun((s) => s.nodeStatus);
  const agents = useMemo(() => new Set(members.map((x) => x.nodeId)), [members]);
  const said = useMemo(() => groupMessages(eventList(log), agents, agents), [log, agents]);
  const working = members.filter((m) => status[m.nodeId] === "running");
  const runId = useRun((s) => s.runId);
  const drafts = useDrafts((s) => (runId ? s.byRun[runId] : undefined));
  const writing = members.filter((m) => drafts?.[m.nodeId]?.kind === "text" && drafts[m.nodeId]!.text.trim());
  const thinking = new Set(members.filter((m) => drafts?.[m.nodeId]?.kind === "thinking").map((m) => m.nodeId));
  return (
    <>
      {said.map((g) => (
        <AgentSays key={g.key} m={g} members={members} />
      ))}
      {writing.map((m) => (
        <div key={`d:${m.nodeId}`} className={`gc-msg role-${m.role}`}>
          <div className="gc-body">
            <div className="gc-head">
              <AgentAvatar icon={m.icon} name={m.name} size={18} />
              <strong>{m.name}</strong>
            </div>
            <div className="gc-bubble gc-draft">
              <Markdown text={drafts![m.nodeId]!.text} />
            </div>
          </div>
        </div>
      ))}
      {pending.map((text, i) => (
        <YouSay key={`p${i}`} text={text} sending />
      ))}
      <div className="gc-working" aria-live="polite">
        <span className="live-dot" aria-hidden />
        {working.length
          ? working.map((m) => m.name).join(", ") + " " + (working.every((m) => thinking.has(m.nodeId)) ? t("pensando…") : t("trabalhando…"))
          : t("Começando…")}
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
        icon: <AgentAvatar icon={m.icon} name={m.name} size={16} />,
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

/**
 * As mensagens da conversa. Separada da caixa de mensagem: digitar e cada evento do time trabalhando não refazem
 * todas as respostas (com conversa longa, cada tecla custava dezenas de milissegundos).
 */
const MessageList = memo(function MessageList({
  messages,
  members,
  labels,
  busy,
  git,
  ask,
  lead,
  conversationId,
  rules,
}: {
  messages: ChatMessage[];
  members: SquadMember[];
  labels: Record<string, string>;
  busy: boolean;
  git: boolean;
  ask: Ask;
  lead: string;
  conversationId: string | undefined;
  rules: ReturnType<typeof useRules>;
}) {
  const lastAssistant = useMemo(() => [...messages].reverse().find((m) => m.role === "assistant"), [messages]);
  const lastUser = useMemo(() => [...messages].reverse().find((m) => m.role === "user"), [messages]);
  return (
    <>
      {messages.map((m) =>
        m.role === "user" ? (
          <div key={m.seq} className="gc-msg role-you">
            <div className="gc-body">
              <div className="gc-head">
                <span>{t("Você")}</span>
              </div>
              <div className="gc-bubble">{shownAsked(m.text)}</div>
              {m.attachments?.length ? <FileList files={m.attachments} compact /> : null}
              {m === lastUser && conversationId && <RuleOffer id={`${conversationId}.${m.seq}`} text={m.text} rules={rules} />}
            </div>
          </div>
        ) : (
          <MalhaSays key={m.seq} m={m} members={members} labels={labels} last={m === lastAssistant && !busy} git={git} asked={askedBefore(messages, m)} ask={ask} lead={lead} />
        ),
      )}
    </>
  );
});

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
  // Os botões do topo escolhem a aba da mesa de trabalho, ao lado da conversa.
  const side = (tab: WorkTab) => useUi.getState().setSessionTab(sessionTab === tab ? "code" : tab, true);
  const termOpen = useLayout((s) => s.showFio && s.bottom === "terminal");
  const toggleTerminal = () => (termOpen ? useLayout.getState().set({ bottom: "fio" }) : useUi.getState().setSessionTab("terminal"));
  const endRef = useRef<HTMLDivElement>(null);
  const liveLen = useRun((s) => s.events.size);
  const closed = current !== null && current.state !== "active";
  const unfinished = !busy && !closed && messages.at(-1)?.role === "user" ? messages.at(-1)! : null;
  const background = conversations.filter((c) => c.id !== current?.id && c.branch && c.state === "active");
  const model = () => loadPref("malha.model").trim() || undefined;
  const cost = useMemo(() => conversationCost(messages), [messages]);
  const tip = useMemo(() => (busy ? null : economyTip(messages, loadPref("malha.model"))), [messages, busy]);
  // Um pedido que a própria tela monta (continuar, revisar, consertar): como se você tivesse escrito.
  const askNow: Ask = (v, to) => {
    if (busy || closed) return;
    const only = to && to.key !== squad.lead.key ? validateGraph(squadGraph(project, squad, { to, solo: soloTeam() })) : undefined;
    void send(to ? `@${to.name} ${v}` : v, model(), [], only);
  };
  // Mesma função a cada desenho (sempre com o estado atual): digitar não redesenha a conversa inteira.
  const askRef = useRef(askNow);
  askRef.current = askNow;
  const ask = useCallback<Ask>((v, to) => askRef.current(v, to), []);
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

  // O que o modo design do navegador (ou outra tela) mandou para cá: entra no campo, sem enviar.
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const draft = useDraft((s) => s.draft);
  useEffect(() => {
    if (!draft) return;
    const d = useDraft.getState().take();
    if (!d) return;
    setText((cur) => (cur.trim() ? `${cur.trimEnd()}\n\n${d.text}` : d.text));
    if (d.files.length > 0) attach.add(d.files);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
      el.scrollTop = el.scrollHeight;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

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
    const only = to && to.key !== squad.lead.key ? validateGraph(squadGraph(project, squad, { to, solo: soloTeam() })) : undefined;
    // A caixa esvazia na hora; se o envio falhar, o texto volta para não se perder.
    const files = attach.files;
    const convId = useChat.getState().current?.id;
    setText("");
    attach.clear();
    if (!(await send(v, model(), files, only))) {
      setText((now) => now || raw);
      attach.add(files);
    } else if (convId) useCodeView.getState().sent(convId);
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
        {conversations.length > 0 ? (
          <select className="chat-select" value={current?.id ?? ""} onChange={(e) => void select(e.target.value || null)} disabled={busy} aria-label={t("Conversa")} title={t("Trocar de conversa (inclui as integradas e descartadas)")}>
            <option value="">{t("Nova sessão")}</option>
            {conversations.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
                {c.state !== "active" ? ` (${c.state === "integrated" ? t("integrada") : t("descartada")})` : ""}
              </option>
            ))}
          </select>
        ) : (
          <strong className="team-chat-title">{t("Nova sessão")}</strong>
        )}
        <span
          className="team-where"
          title={`${project.repo}\n${current?.branch ? t("Esta conversa trabalha numa cópia própria (worktree), porque outra execução já usava a pasta.") : t("O time trabalha direto na pasta do projeto; cada pedido tem um ponto de restauração para desfazer.")}`}
        >
          {project.name}
          {current?.branch ? ` · ${current.branch}` : ""}
        </span>
        <span className="spacer" />
        {current && cost.replies > 0 && (
          <span className="gc-cost" title={t("O que esta conversa já gastou em {n} resposta(s)", { n: cost.replies })}>
            {cost.usd > 0 ? usd(cost.usd) : t("na assinatura")}
            {cost.tokens > 0 && ` · ${t("{n} tokens", { n: compact(cost.tokens) })}`}
          </span>
        )}
        <button className={`icon-btn${termOpen ? " on" : ""}`} onClick={toggleTerminal} title={t("Terminal e o app do projeto, ao lado da conversa")} aria-label={t("Terminal")} aria-pressed={termOpen}>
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
            <h2>{t("Por onde começamos?")}</h2>
            <p className="gc-empty-sub">
              {t("O time trabalha em")} <code>{project.repo}</code>. {t("Cada pedido tem um ponto de volta para desfazer.")}
            </p>
            <div className="gc-examples">
              {EXAMPLES.map((ex) => (
                <button
                  key={ex}
                  onClick={() => {
                    setText(ex);
                    requestAnimationFrame(() => inputRef.current?.focus());
                  }}
                >
                  <CornerDownRight size={14} aria-hidden /> {ex}
                </button>
              ))}
            </div>
            <div className="gc-team">
              <div className="gc-team-head">
                <span>{t("Quem trabalha nesta sessão")}</span>
                <button className="link-btn" onClick={() => useUi.getState().setProjectOpen(true)}>
                  {t("Mudar o time")}
                </button>
              </div>
              {members.map((m) => (
                <div key={m.key} className="gc-team-row">
                  <AgentAvatar icon={m.icon} name={m.name} size={24} />
                  <strong>{m.name}</strong>
                  {m.key === squad.lead.key && <span className="gc-lead">{t("líder")}</span>}
                  <span className="gc-team-about">{m.key === squad.lead.key ? t("conversa com você e decide quem chamar") : m.about}</span>
                </div>
              ))}
              <p className="gc-team-hint">{others.length ? t("Para falar direto com alguém, comece com @nome. Você pode escrever enquanto o time trabalha.") : t("Você pode escrever enquanto ele trabalha.")}</p>
            </div>
          </div>
        )}
        <MessageList messages={messages} members={members} labels={labels} busy={busy} git={git} ask={ask} lead={squad.lead.name} conversationId={current?.id} rules={rules} />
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
          <FallbackBanner />
          <div className="team-input" onClick={(e) => e.target === e.currentTarget && inputRef.current?.focus()}>
            <MyEdits />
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
              ref={inputRef}
              rows={2}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={onKey}
              onPaste={attach.onPaste}
              placeholder={busy ? t("Fale com {name} enquanto ele trabalha… @nome para outro", { name: speaking.name }) : t("Peça o que precisa… @ para falar com alguém ou citar um arquivo, / para comandos")}
              aria-label={t("Mensagem")}
            />
            <div className="team-composer-actions">
              <AttachButton onClick={attach.pick} label="" />
              <span className="spacer" />
              {busy && (
                <button className="team-stop" onClick={() => void cancel()} title={t("Para o time")}>
                  <Square size={10} fill="currentColor" aria-hidden /> {t("Parar")}
                </button>
              )}
              <button className="team-send" disabled={!text.trim()} onClick={() => void submit()} aria-label={t("Enviar")} title={t("Enviar (Enter)")}>
                <ArrowUp size={15} strokeWidth={2} aria-hidden />
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

/** Abre e fecha o navegador embutido ao lado da conversa. */
function BrowserButton() {
  const open = useUi((s) => s.sessionTab === "browser");
  return (
    <button className={`icon-btn${open ? " on" : ""}`} onClick={() => useUi.getState().setBrowserOpen(!open)} title={t("Navegador: o mesmo que o time usa, com os seus logins")} aria-label={t("Navegador")} aria-pressed={open}>
      <Globe size={15} />
    </button>
  );
}

/** A aba Mudanças: o que cada pedido desta sessão mudou, com o diff e o desfazer de cada um. */
const NO_COMMENTS: DiffComment[] = [];

/** Tudo o que a sessão mudou, para revisar como num PR: comentar linhas (os comentários voltam a quem lidera),
 *  gravar commit, enviar a branch e abrir o pull request. */
function SessionReview({ lead, ask }: { lead: string; ask: (text: string) => void }) {
  const current = useChat((s) => s.current);
  const busy = useChat((s) => s.busy);
  const count = useChat((s) => s.messages.length);
  const notify = useUi((s) => s.notify);
  const convId = current?.id ?? "";
  const comments = useDiffComments((s) => s.byConv[convId] ?? NO_COMMENTS);
  const [info, setInfo] = useState<SessionChangesInfo | null>(null);
  const [tick, setTick] = useState(0);
  const [working, setWorking] = useState<"commit" | "push" | "pr" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [opened, setOpened] = useState(0);
  useEffect(() => {
    if (!convId || busy) return;
    let alive = true;
    bridge.chat
      .sessionChanges(convId)
      .then((r) => alive && setInfo(r))
      .catch(() => alive && setInfo(null));
    return () => {
      alive = false;
    };
  }, [convId, busy, count, tick]);
  if (!current || !info?.changes) return null;
  const active = current.state === "active";
  const review: DiffReview | undefined = active
    ? { comments, add: (c) => useDiffComments.getState().add(convId, c), remove: (id) => useDiffComments.getState().remove(convId, id) }
    : undefined;
  const run = async (kind: "commit" | "push" | "pr", job: () => Promise<string | null>) => {
    setWorking(kind);
    try {
      const done = await job();
      if (done) notify({ kind: "info", text: done });
      setTick((x) => x + 1);
    } catch (err) {
      notify({ kind: "error", text: errorText(err) });
    } finally {
      setWorking(null);
    }
  };
  const commit = (msg: string) =>
    run("commit", async () => {
      const made = await bridge.chat.commit(convId, msg);
      setMessage(null);
      return made ? t("Commit gravado na branch da sessão.") : t("Nada novo para o commit.");
    });
  const sendReview = () => {
    const text = reviewMessage(comments);
    // Com o time trabalhando, vai para o campo da Conversa (Enter manda como recado para quem está trabalhando).
    if (busy) {
      useDraft.getState().put({ text, files: [] });
      useUi.getState().setSessionTab("chat");
    } else ask(text);
    useDiffComments.getState().clear(convId);
  };
  const state = info.branch
    ? [
        info.uncommitted > 0 && (info.uncommitted === 1 ? t("1 arquivo sem commit") : t("{n} arquivos sem commit", { n: info.uncommitted })),
        info.commits > 0 && (info.commits === 1 ? t("1 commit") : t("{n} commits", { n: info.commits })),
        info.unpushed === null ? t("branch ainda não enviada") : info.unpushed > 0 ? t("{n} para enviar", { n: info.unpushed }) : t("enviada"),
      ]
        .filter(Boolean)
        .join(" · ")
    : t("direto na pasta (sem branch: commit e PR você faz pelo git)");
  return (
    <div className="sess-review">
      <div className="sess-review-head">
        <strong>{t("Tudo nesta sessão")}</strong>
        <span className="muted">{state}</span>
      </div>
      {info.branch && active && (
        <div className="sess-git">
          {message === null ? (
            <button disabled={busy || working !== null || info.uncommitted === 0} onClick={() => setMessage(current.title)} title={t("Grava o que está pendente como um commit na branch da sessão")}>
              <GitCommitHorizontal size={13} aria-hidden /> {t("Commit")}
            </button>
          ) : (
            <form
              className="sess-commit"
              onSubmit={(e) => {
                e.preventDefault();
                if (message.trim()) void commit(message);
              }}
            >
              <input autoFocus value={message} onChange={(e) => setMessage(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setMessage(null)} aria-label={t("Mensagem do commit")} maxLength={4000} />
              <button className="primary" type="submit" disabled={!message.trim() || working !== null}>
                {working === "commit" ? t("Gravando…") : t("Gravar")}
              </button>
              <button type="button" onClick={() => setMessage(null)}>
                {t("Cancelar")}
              </button>
            </form>
          )}
          <button
            disabled={busy || working !== null || (info.unpushed === 0 && info.uncommitted === 0)}
            onClick={() =>
              void run("push", async () => {
                await bridge.chat.prPush(convId);
                return t("Branch enviada ao GitHub.");
              })
            }
            title={t("Envia a branch da sessão ao GitHub (o que estiver sem commit entra num commit antes)")}
          >
            <Upload size={13} aria-hidden /> {working === "push" ? t("Enviando…") : t("Enviar (push)")}
          </button>
          <button
            disabled={busy || working !== null}
            onClick={() =>
              void run("pr", async () => {
                const pr = await bridge.chat.pullRequest(convId);
                setOpened((x) => x + 1);
                return t("Pull request aberto: {url}", { url: pr.url });
              })
            }
            title={t("Envia a branch e abre um pull request (precisa do GitHub CLI conectado)")}
          >
            <GitPullRequest size={13} aria-hidden /> {working === "pr" ? t("Abrindo…") : t("Abrir PR")}
          </button>
        </div>
      )}
      {info.branch && <PrCycle conversationId={convId} opened={opened} lead={lead} ask={ask} />}
      {comments.length > 0 && (
        <div className="sess-review-send" role="status">
          <MessageSquare size={13} aria-hidden />
          <span>{comments.length === 1 ? t("1 comentário no diff") : t("{n} comentários no diff", { n: comments.length })}</span>
          <span className="spacer" />
          <button className="primary" onClick={sendReview} disabled={!active}>
            <Send size={12} aria-hidden /> {t("Mandar para {name}", { name: lead })}
          </button>
          <button onClick={() => useDiffComments.getState().clear(convId)}>{t("Limpar")}</button>
        </div>
      )}
      {active && comments.length === 0 && <p className="muted sess-review-hint">{t("Passe o mouse numa linha do diff e clique no balão para comentar. Os comentários vão juntos para {name}.", { name: lead })}</p>}
      <ChangesView changes={info.changes} review={review} startOpen />
    </div>
  );
}

function SessionChanges({ lead, ask }: { lead: string; ask: (text: string) => void }) {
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
      <SessionReview lead={lead} ask={ask} />
      {!replies.length ? (
        <p className="team-hint">{t("Nenhum pedido ainda. Cada pedido que mudar arquivos aparece aqui, com o diff e o botão de desfazer.")}</p>
      ) : (
        <ol className="sess-changes">
          <li className="sess-changes-title">{t("Por pedido")}</li>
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

/** O Fio do time: quem está fazendo o quê e os últimos passos (quem começou, quem chamou quem, permissões e entregas).
 *  Clicar num passo mostra o detalhe (o pedido, a resposta, o erro). A altura vem do layout. */
function TeamFio({ squad, speaking, labels, live }: { squad: Squad; speaking: SquadMember; labels: Record<string, string>; live: boolean }) {
  const status = useRun((s) => s.nodeStatus);
  const log = useRun((s) => s.events);
  const conversationId = useChat((s) => s.current?.id);
  const [pending] = usePendingNotes(conversationId);
  const steps = useMemo(() => fioSteps(eventList(log), labels), [log, labels]);
  const [sel, setSel] = useState<string | null>(null);
  const chosen: FioStep | null = steps.find((x) => x.key === sel) ?? null;
  const listRef = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [steps.length]);
  const notes = squad.members.flatMap((m) => (m.key === speaking.key ? [] : (pending[m.nodeId] ?? []).map((text) => ({ who: m.name, text }))));
  const stateOf = (nodeId: string) => {
    const st = live ? status[nodeId] : undefined;
    return st === "running" ? t("trabalhando") : st === "ok" ? t("entregou") : st === "failed" ? t("falhou") : t("livre");
  };
  return (
    <section className="fio" aria-label={t("Fio do time")}>
      <header className="fio-head">
        <span className="fio-title">{t("Fio do time")}</span>
        <span className="fio-sub">
          {squad.members.length > 1
            ? t("{lead} lidera e chama os outros quando precisa", { lead: squad.lead.name })
            : t("{lead} trabalha sozinho. Crie agentes em Agentes para montar um time.", { lead: squad.lead.name })}
        </span>
        <span className="spacer" />
        <span className="fio-members">
          {squad.members.map((m) => (
            <span key={m.nodeId} className={`fio-member${live && status[m.nodeId] === "running" ? " busy" : ""}`} title={`${m.name}: ${stateOf(m.nodeId)}`}>
              <AgentAvatar icon={m.icon} name={m.name} size={14} />
              <span className="fio-member-name">{m.name}</span>
            </span>
          ))}
        </span>
      </header>
      {steps.length === 0 ? (
        <p className="fio-empty">{t("Quando o time trabalhar, cada passo aparece aqui: quem começou, quem chamou quem, o que pediu e o que entregou.")}</p>
      ) : (
        <>
          <ol className="fio-steps" ref={listRef}>
            {steps.map((x) => (
              <li key={x.key}>
                <button className={`fio-step tone-${x.tone}${sel === x.key ? " on" : ""}`} onClick={() => setSel(sel === x.key ? null : x.key)} aria-pressed={sel === x.key} title={x.detail ? t("Ver o detalhe") : undefined}>
                  <span className="fio-step-top">
                    <span className="fio-dot" aria-hidden />
                    <span className="fio-time">{stepTime(x.ts, intlLocale())}</span>
                  </span>
                  <strong className="fio-who">{x.who}</strong>
                  <span className="fio-what">{x.what}</span>
                </button>
              </li>
            ))}
          </ol>
          <div className="fio-detail">
            {chosen ? (
              <>
                <span className="fio-detail-head">
                  {chosen.who} · {chosen.what}
                </span>
                <pre>{chosen.detail ?? t("Sem mais detalhes.")}</pre>
              </>
            ) : notes.length > 0 ? (
              notes.map((n, i) => (
                <p key={i} className="team-pending" title={t("Chega na próxima vez que ele for chamado")}>
                  {t("recado na fila para {name}: {text}", { name: n.who, text: n.text })}
                </p>
              ))
            ) : (
              squad.members.length > 1 && (
                <p className="fio-hint">{t("Para falar com alguém do time, escreva @nome na conversa. Quem está trabalhando recebe no próximo passo; os outros, quando forem chamados.")}</p>
              )
            )}
          </div>
        </>
      )}
    </section>
  );
}

// ── A tela ───────────────────────────────────────────────────────────────

export function TeamView() {
  const projects = useProjects((s) => s.list);
  const currentId = useProjects((s) => s.currentId);
  const loaded = useProjects((s) => s.loaded);
  const agents = useAgents((s) => s.agents);
  const project = projects.find((p) => p.id === currentId) ?? projects[0] ?? null;

  // Sem projeto escolhido: abre no primeiro.
  useEffect(() => {
    if (loaded && !currentId && projects[0]) useProjects.getState().select(projects[0].id);
  }, [loaded, currentId, projects]);

  if (!project) {
    return (
      <main className="page team-empty-page">
        <FirstUse />
      </main>
    );
  }
  return <TeamProject key={project.id} project={project} agents={agents} />;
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

/** Com o Codex como fonte de IA, quem conversa com você trabalha sozinho (o Codex ainda não chama outros agentes). */
const soloTeam = () => useSettings.getState().settings?.provider === "codex";

function TeamProject({ project, agents }: { project: Project; agents: AgentProfile[] }) {
  const git = useProjects((s) => s.status[project.id]?.git);
  const solo = useSettings((s) => s.settings?.provider === "codex");
  // O nome da IA direto muda com a fonte (solo): o time é montado de novo.
  const squad = useMemo(() => squadOf(project, agents), [project, agents, solo]);
  const members = squad.members;
  const validation = useMemo(() => validateGraph(squadGraph(project, squad, { solo })), [project, squad, solo]);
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
    void useChat
      .getState()
      .open(squadGraphId(project.id), { source: () => validation, autoStart: { cwd: project.repo, isolate: git ? "auto" : false } })
      .then(async () => {
        // Um pedido feito no Início abre uma sessão nova com ele.
        const ask = useUi.getState().takeAsk(project.id);
        if (!ask) return;
        const chat = useChat.getState();
        await chat.select(null);
        void chat.send(ask.text, loadPref("malha.model").trim() || undefined);
      });
  }, [project.id, project.repo, git, validation]);

  // O navegador abre sozinho (na mesa de trabalho) quando um agente começa a usá-lo: você vê o que ele faz.
  const tab = useUi((s) => s.sessionTab);
  const browserAgent = useBrowserState().agent;
  useEffect(() => {
    if (browserAgent) useUi.getState().setBrowserOpen(true);
  }, [browserAgent]);
  const showChat = useLayout((s) => s.showChat);
  const showFio = useLayout((s) => s.showFio);
  const chatRight = useLayout((s) => s.chatRight);
  const chatW = useLayout((s) => s.chatW);
  const fioH = useLayout((s) => s.fioH);
  const bottom = useLayout((s) => s.bottom);

  // O que cada um está fazendo agora, numa frase (a última linha do andamento dele).
  const status = Object.fromEntries(
    members.map((m) => [m.nodeId, busy && nodeStatus[m.nodeId] === "running" ? (tail[m.nodeId]?.at(-1)?.text ?? t("trabalhando…")) : undefined]),
  );
  // O terminal e o app mandam o que apareceu para quem conversa com você.
  const ask = (text: string) => {
    const chat = useChat.getState();
    if (chat.busy || (chat.current && chat.current.state !== "active")) return;
    void chat.send(text, loadPref("malha.model").trim() || undefined);
    useUi.getState().setSessionTab("chat");
  };
  const closed = useChat((s) => s.current !== null && s.current.state !== "active");
  const reviewing = useChat((s) => !!s.current?.review);
  const merging = useConflictsOf(useChat((s) => s.current?.id ?? null));
  // Para um agente do time, direto ("@nome"): o Revisor numa revisão, o Dev numa correção.
  const sendTo = (member: SquadMember | undefined, text: string) => {
    const chat = useChat.getState();
    const full = member && member.key !== squad.lead.key ? `@${member.name} ${text}` : text;
    if (chat.busy) {
      useDraft.getState().put({ text: full, files: [] });
      useUi.getState().setSessionTab("chat");
      return;
    }
    const only = member && member.key !== squad.lead.key ? validateGraph(squadGraph(project, squad, { to: member, solo: soloTeam() })) : undefined;
    void chat.send(full, loadPref("malha.model").trim() || undefined, undefined, only);
  };
  const toDev = (text: string) => sendTo(members.find((m) => m.role === "dev"), text);
  const startReview = async (target: ReviewTarget, tests: boolean) => {
    const { conversation, request } = await bridge.review.start(project.id, squadGraphId(project.id), target, tests);
    useChat.getState().adopt(conversation);
    useUi.getState().setSessionTab("code", true);
    // O revisor da revisão de PR é do Malha (só lê), não um agente do time.
    sendTo(builtinMember("rev"), request);
  };
  const projectOpen = useUi((s) => s.projectOpen);
  const [consoleTab, setConsoleTab] = useState<ConsoleTab>("terminal");
  const work =
    tab === "browser" ? (
      <BrowserPanel onClose={() => useUi.getState().setBrowserOpen(false)} />
    ) : tab === "security" ? (
      <SecurityPanel project={project} lead={squad.lead.name} ask={ask} busy={busy || closed} />
    ) : tab === "traffic" ? (
      <TrafficPanel project={project} lead={squad.lead.name} ask={ask} busy={busy || closed} />
    ) : tab === "team" ? (
      <TeamPanel project={project} squad={squad} solo={!!squad.lead.codex || soloTeam()} />
    ) : tab === "editor" ? (
      <EditorPanel project={project} />
    ) : reviewing ? (
      <ReviewPanel toDev={toDev} />
    ) : merging ? (
      <ConflictsView lead={squad.lead.name} ask={ask} />
    ) : (
      <CodeWorkspace requests={<SessionChanges lead={squad.lead.name} ask={ask} />} />
    );
  // A conversa fica num painel próprio, à esquerda ou à direita da mesa de trabalho (botão Layout).
  const chat = showChat && (
    <div className="sess-chat" style={{ width: chatW }}>
      <GroupChat project={project} squad={squad} speaking={speaking} labels={labels} rules={rules} git={git === true} />
    </div>
  );
  const chatSplit = showChat && <Splitter axis="x" size="chatW" invert={chatRight} label={t("Largura da conversa")} />;

  return (
    <ChatLabels.Provider value={labels}>
      <main className="team-view sess-shell">
        {!validation.ok && <p className="field-error team-problem">{t("O time deste projeto tem um problema: {issue}", { issue: validation.issues[0] ?? "" })}</p>}
        <div className="sess-panes">
          {!chatRight && chat}
          {!chatRight && chatSplit}
          <section className="sess-work" aria-label={t("Mesa de trabalho")}>
            <WorkTabs project={project} browserBusy={!!browserAgent} />
            <div className="sess-work-body">{work}</div>
            {showFio && (
              <>
                <Splitter axis="y" size="fioH" invert label={t("Altura do painel de baixo")} />
                <div className="sess-bottom" style={{ height: fioH }}>
                  <div className="sess-bottom-tabs" role="tablist" aria-label={t("Painel de baixo")}>
                    <button role="tab" aria-selected={bottom === "fio"} className={bottom === "fio" ? "on" : undefined} onClick={() => useLayout.getState().set({ bottom: "fio" })}>
                      <Users size={12} aria-hidden /> {t("Fio do time")}
                      {busy && <span className="live-dot" aria-hidden />}
                    </button>
                    <button role="tab" aria-selected={bottom === "terminal"} className={bottom === "terminal" ? "on" : undefined} onClick={() => useLayout.getState().set({ bottom: "terminal" })}>
                      <SquareTerminal size={12} aria-hidden /> {t("Terminal")}
                    </button>
                    <span className="spacer" />
                    <button className="icon-btn" onClick={() => useLayout.getState().set({ showFio: false })} aria-label={t("Esconder o painel de baixo")} title={t("Esconder o painel de baixo")}>
                      <X size={13} />
                    </button>
                  </div>
                  {bottom === "terminal" ? (
                    <ProjectConsole project={project} tab={consoleTab} setTab={setConsoleTab} onClose={() => useLayout.getState().set({ bottom: "fio" })} lead={squad.lead.name} ask={ask} busy={busy || closed} git={git === true} pane />
                  ) : (
                    <TeamFio squad={squad} speaking={speaking} labels={labels} live={busy} />
                  )}
                </div>
              </>
            )}
          </section>
          {chatRight && chatSplit}
          {chatRight && chat}
        </div>
        {projectOpen && <ProjectDialog project={project} squad={squad} agents={agents} status={status} rules={rules} busy={busy} />}
        <ReviewPickDialog project={project} start={startReview} />
      </main>
    </ChatLabels.Provider>
  );
}

/** As configurações do projeto aberto: o time, as regras, o navegador e as conferências; e tirar o projeto. */
function ProjectDialog(props: { project: Project; squad: Squad; agents: AgentProfile[]; status: Record<string, string | undefined>; rules: ReturnType<typeof useRules>; busy: boolean }) {
  const close = () => useUi.getState().setProjectOpen(false);
  const { project, busy } = props;
  // Esc fecha, como nas Configurações.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => e.key === "Escape" && useUi.getState().setProjectOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const remove = () => {
    if (!window.confirm(t("Tirar o projeto \"{name}\" do Malha?\n\nA pasta e os arquivos dele não são apagados.", { name: project.name }))) return;
    close();
    void useProjects.getState().remove(project.id);
  };
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal project-modal" role="dialog" aria-modal="true" aria-label={t("Projeto")}>
        <header className="project-modal-head">
          <AgentAvatar icon={project.icon} name={project.name} size={22} />
          <strong>{project.name}</strong>
          <code className="muted">{project.repo}</code>
          <span className="spacer" />
          <button className="icon-btn" onClick={close} aria-label={t("Fechar")}>
            <X size={16} />
          </button>
        </header>
        <div className="project-modal-body">
          <TeamWork project={project} squad={props.squad} busy={busy} />
          <TeamSide {...props} />
          <ProjectMemory project={project} />
        </div>
        <div className="modal-actions">
          <button className="danger" disabled={busy} onClick={remove}>
            {t("Tirar o projeto")}
          </button>
          <span className="spacer" />
          <button className="primary" onClick={close}>
            {t("Pronto")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** A memória do projeto: o resumo que todo agente recebe. Mapear roda um agente que só lê o repositório. */
function ProjectMemory({ project }: { project: Project }) {
  const mapping = useProjects((s) => s.mapping?.projectId === project.id);
  const saved = project.memory ?? "";
  const [text, setText] = useState(saved);
  useEffect(() => setText(saved), [saved]);
  const dirty = text !== saved;
  const map = () => void useProjects.getState().map(project.id);
  return (
    <section className="project-memory" aria-label={t("Memória do projeto")}>
      <span className="team-label">{t("Memória do projeto")}</span>
      <span className="team-hint">{t("Um resumo do projeto que todo agente recebe. Fica só no Malha, não no repositório.")}</span>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={8} placeholder={t("Ainda sem memória. Mapeie o projeto ou escreva aqui.")} disabled={mapping} />
      <div className="project-memory-actions">
        <button onClick={map} disabled={mapping} title={t("Um agente lê o repositório (sem mudar nada) e escreve o resumo")}>
          {mapping ? t("Mapeando…") : saved ? t("Atualizar a memória") : t("Mapear o projeto")}
        </button>
        <span className="spacer" />
        {dirty && (
          <button className="primary" onClick={() => void useProjects.getState().setMemory(project.id, text)}>
            {t("Salvar a memória")}
          </button>
        )}
      </div>
    </section>
  );
}

/** O pedido (a mensagem sua) logo antes de uma resposta. */
function askedBefore(messages: ChatMessage[], reply: ChatMessage): string | undefined {
  const i = messages.indexOf(reply);
  for (let k = i - 1; k >= 0; k--) if (messages[k]!.role === "user") return messages[k]!.text;
  return undefined;
}
