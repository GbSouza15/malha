import {
  Brain,
  Check,
  CircleX,
  Download,
  GitMerge,
  GitPullRequest,
  GraduationCap,
  ListChecks,
  MessageSquare,
  Play,
  RefreshCw,
  Send,
  SquareTerminal,
  Trash2,
  Undo2,
  Workflow,
  Zap,
  type LucideIcon,
  Mail,
  Plug,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { RECEIPT_CHECK_KINDS, type ReceiptCheckKind, type TimelineData, type TimelineItem } from "../../../shared/api";
import { receiptCheckLabel } from "../lib/receipt";
import { timelineCsv } from "../../../shared/timeline";
import { bridge } from "../lib/bridge";
import { intlLocale, t } from "../lib/i18n";
import { loadPref, savePref } from "../lib/prefs";
import { useCurrentProject } from "../state/projects";
import { useRun } from "../state/run";
import { useUi } from "../state/ui";
import { errorText } from "../lib/errors";
import { baseName } from "../lib/projectPath";

// Linha do tempo (auditoria): tudo o que aconteceu no projeto em uso (ou em todos), dia a dia, com quem fez e
// quanto custou. Serve para lembrar o que foi feito, conferir as decisões e mostrar para alguém (exporta em CSV).

type Filter = "all" | "runs" | "approvals" | "code" | "lessons" | "memory";
const FILTERS = (): Array<{ id: Filter; label: string }> => [
  { id: "all", label: t("Tudo") },
  { id: "runs", label: t("Execuções") },
  { id: "approvals", label: t("Aprovações") },
  { id: "code", label: t("Código") },
  { id: "lessons", label: t("Lições") },
  { id: "memory", label: t("Memória") },
];
const PERIODS = (): Array<{ days: number; label: string }> => [
  { days: 7, label: t("7 dias") },
  { days: 30, label: t("30 dias") },
  { days: 90, label: t("90 dias") },
  { days: 0, label: t("Tudo") },
];
const CODE = new Set<TimelineItem["kind"]>(["integrated", "discarded", "merge", "merge.undone", "pr", "pr.merged", "pr.reviewed", "reject", "chat.integrated", "chat.discarded", "chat.undone", "project.checks", "project.connectors", "email", "terminal", "action"]);
const matches = (i: TimelineItem, f: Filter) =>
  f === "all" ||
  (f === "runs" && i.kind === "run") ||
  (f === "approvals" && i.kind === "approval") ||
  (f === "code" && CODE.has(i.kind)) ||
  (f === "lessons" && i.kind === "lesson") ||
  (f === "memory" && i.kind === "memory");

const usd = (v: number) => (v < 0.01 ? `US$ ${v.toFixed(4)}` : `US$ ${v.toFixed(2)}`);
const short = (sha: string) => sha.slice(0, 7);
const quote = (s: string, max = 140) => `“${s.length > max ? `${s.slice(0, max - 1)}…` : s}”`;

const STATUS = (): Record<string, string> => ({
  completed: t("concluída"),
  failed: t("falhou"),
  cancelled: t("cancelada"),
  interrupted: t("interrompida"),
  running: t("rodando"),
});

function duration(from: string, to: string | null): string {
  if (!to) return "";
  const s = Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 1000));
  if (s < 60) return t("{n} s", { n: s });
  const m = Math.round(s / 60);
  return m < 60 ? t("{n} min", { n: m }) : t("{h} h {m} min", { h: Math.floor(m / 60), m: m % 60 });
}

interface Look {
  icon: LucideIcon;
  tone: "run" | "ok" | "bad" | "code" | "learn" | "memory";
  text: string;
  who: string;
  meta?: string;
}

/** O que cada item diz, em uma frase. */
export function describeItem(i: TimelineItem): Look {
  switch (i.kind) {
    case "run": {
      const who = i.trigger ? t("Gatilho “{name}”", { name: i.trigger }) : i.conversation ? t("Conversa") : t("Você");
      const parts = [
        i.steps === 1 ? t("1 etapa") : t("{n} etapas", { n: i.steps }),
        ...(i.files ? [i.files === 1 ? t("1 arquivo mudou") : t("{n} arquivos mudaram", { n: i.files })] : []),
        duration(i.at, i.finishedAt),
      ].filter(Boolean);
      return {
        icon: i.conversation ? MessageSquare : i.trigger ? Zap : Workflow,
        tone: i.status === "failed" ? "bad" : "run",
        // Ticket: o título já diz o que é (o pedido inteiro ao agente é longo demais aqui)
        text: i.graphId === "malha-ticket" ? t("Ticket {name}", { name: i.name }) : t("{name}: {task}", { name: i.name, task: quote(i.task) }),
        who,
        meta: parts.join(" · "),
      };
    }
    case "approval": {
      const target = i.agent ?? i.label ?? i.step;
      if (i.approved) return { icon: Check, tone: "ok", text: i.agent ? t("Você aprovou o trabalho de {agent}", { agent: target }) : t("Você aprovou “{step}”", { step: target }), who: t("Você"), meta: i.comment ? quote(i.comment) : i.name };
      return {
        icon: i.rework ? Undo2 : CircleX,
        tone: "bad",
        text: i.rework ? t("Você devolveu para {agent} refazer", { agent: target }) : i.agent ? t("Você reprovou o trabalho de {agent}", { agent: target }) : t("Você reprovou “{step}”", { step: target }),
        who: t("Você"),
        meta: [i.comment ? quote(i.comment) : "", i.name].filter(Boolean).join(" · "),
      };
    }
    case "integrated":
      return { icon: GitMerge, tone: "code", text: t("O trabalho de “{name}” entrou em {into}", { name: i.name, into: i.into ?? "" }), who: t("Você"), meta: i.branch };
    case "discarded":
      return { icon: Trash2, tone: "code", text: t("Você descartou o trabalho de “{name}”", { name: i.name }), who: t("Você"), meta: i.branch };
    case "merge":
      return { icon: GitMerge, tone: "code", text: t("Você juntou {source} em {target}", { source: i.source, target: i.target }), who: t("Você"), meta: t("commit {sha}", { sha: short(i.commit) }) };
    case "merge.undone":
      return { icon: Undo2, tone: "code", text: t("Você desfez o merge em {target}", { target: i.target }), who: t("Você") };
    case "pr":
      return { icon: GitPullRequest, tone: "code", text: t("Pull request aberto: {title}", { title: quote(i.title, 90) }), who: t("Você"), meta: `${i.branch} → ${i.base}` };
    case "pr.merged":
      return { icon: GitMerge, tone: "code", text: t("Pull request mesclado sozinho: {title}", { title: quote(i.title, 90) }), who: t("Malha"), meta: t("os testes passaram · entrou em {base}", { base: i.base }) };
    case "pr.reviewed":
      return {
        icon: GitPullRequest,
        tone: i.decision === "REQUEST_CHANGES" ? "bad" : i.decision === "APPROVE" ? "ok" : "code",
        text:
          i.decision === "APPROVE"
            ? t("Você aprovou o PR #{n}: {title}", { n: i.number, title: quote(i.title, 90) })
            : i.decision === "REQUEST_CHANGES"
              ? t("Você pediu mudanças no PR #{n}: {title}", { n: i.number, title: quote(i.title, 90) })
              : t("Você comentou o PR #{n}: {title}", { n: i.number, title: quote(i.title, 90) }),
        who: t("Você"),
        meta: i.comments === 1 ? t("1 comentário nas linhas") : t("{n} comentários nas linhas", { n: i.comments }),
      };
    case "reject":
      return { icon: CircleX, tone: "bad", text: t("Você rejeitou um trecho de {file}", { file: baseName(i.path) }), who: t("Você"), meta: i.path };
    case "lesson":
      return {
        icon: GraduationCap,
        tone: "learn",
        text: t("{agent} aprendeu: {text}", { agent: i.agent, text: quote(i.text) }),
        who: t("Você"),
        meta: i.source === "approval" ? t("da aprovação") : i.source === "review" ? t("da revisão") : t("escrita por você"),
      };
    case "memory":
      return i.how === "mapped"
        ? { icon: Brain, tone: "memory", text: t("A memória de {project} foi mapeada", { project: i.project }), who: t("Mapeador") }
        : { icon: Brain, tone: "memory", text: t("Você editou a memória de {project}", { project: i.project }), who: t("Você") };
    case "chat.integrated":
      return { icon: GitMerge, tone: "code", text: t("A conversa “{title}” entrou em {into}", { title: i.title, into: i.into ?? "" }), who: t("Você"), meta: i.branch };
    case "chat.discarded":
      return { icon: Trash2, tone: "code", text: t("Você descartou a conversa “{title}”", { title: i.title }), who: t("Você"), meta: i.branch };
    case "chat.undone":
      return {
        icon: Undo2,
        tone: "code",
        text: t("Você desfez um pedido da conversa “{title}”", { title: i.title }),
        who: t("Você"),
        meta: i.restored === 1 ? t("1 arquivo voltou") : t("{n} arquivos voltaram", { n: i.restored }),
      };
    case "action":
      return {
        icon: Send,
        tone: "code",
        text: i.by === "agent"
          ? (i.ok ? t("Um agente usou a Ação “{name}”", { name: i.name }) : t("Um agente tentou usar a Ação “{name}” e não deu certo", { name: i.name }))
          : (i.ok ? t("Você testou a Ação “{name}”", { name: i.name }) : t("Você testou a Ação “{name}” e não deu certo", { name: i.name })),
        who: i.by === "agent" ? t("Agente") : t("Você"),
        meta: [i.host, i.status ? `HTTP ${i.status}` : "", i.error ?? ""].filter(Boolean).join(" · "),
      };
    case "terminal":
      return { icon: SquareTerminal, tone: "code", text: t("Você rodou um comando no terminal da Conversa"), who: t("Você"), meta: i.command };
    case "project.connectors":
      return {
        icon: Plug,
        tone: "code",
        text: i.connectors.length ? t("Você mudou os conectores do time em “{name}”", { name: i.name }) : t("Você desligou os conectores do time em “{name}”", { name: i.name }),
        who: t("Você"),
        meta: i.connectors.map((c) => (c === "navegador" ? t("Navegador") : c === "email" ? t("E-mail") : c)).join(", "),
      };
    case "email":
      return {
        icon: Mail,
        tone: "code",
        text: i.ok ? t("Um agente mandou um e-mail: “{subject}”", { subject: i.subject }) : t("Um agente tentou mandar um e-mail e não deu certo: “{subject}”", { subject: i.subject }),
        who: t("Agente"),
        meta: [i.to, i.error ?? ""].filter(Boolean).join(" · "),
      };
    case "project.checks":
      return {
        icon: ListChecks,
        tone: "code",
        text: i.checks.length
          ? t("Você ligou as conferências depois de cada pedido em “{name}”", { name: i.name })
          : t("Você desligou as conferências depois de cada pedido em “{name}”", { name: i.name }),
        who: t("Você"),
        meta: i.checks.map((k) => (RECEIPT_CHECK_KINDS as readonly string[]).includes(k) ? receiptCheckLabel(k as ReceiptCheckKind) : k).join(", "),
      };
  }
}

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(today) - start(d)) / 86_400_000);
  if (diff === 0) return t("Hoje");
  if (diff === 1) return t("Ontem");
  return d.toLocaleDateString(intlLocale(), { weekday: "long", day: "numeric", month: "long", ...(d.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}) });
}
const dayKey = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

async function openReport(runId: string): Promise<void> {
  try {
    useRun.getState().openHistorical(await bridge.history.events(runId));
    useUi.getState().setReport(true);
  } catch (err) {
    useUi.getState().notify({ kind: "error", text: t("Não foi possível abrir a run: {error}", { error: err instanceof Error ? err.message : String(err) }) });
  }
}

function Row({ item }: { item: TimelineItem }) {
  const look = describeItem(item);
  const Icon = look.icon;
  const time = new Date(item.at).toLocaleTimeString(intlLocale(), { hour: "2-digit", minute: "2-digit" });
  return (
    <li className={`tl-row tone-${look.tone}`}>
      <span className="tl-time">{time}</span>
      <span className="tl-icon" aria-hidden>
        <Icon size={14} />
      </span>
      <div className="tl-body">
        <p className="tl-text">
          {look.text}
          {item.kind === "run" && item.status !== "completed" && <span className={`chip chip-${item.status}`}>{STATUS()[item.status]}</span>}
        </p>
        <p className="tl-meta muted">
          <span className="tl-who">{look.who}</span>
          {look.meta && <> · {look.meta}</>}
        </p>
      </div>
      <div className="tl-side">
        {item.kind === "run" && item.costUsd > 0 && <span className="tl-cost">{usd(item.costUsd)}</span>}
        {"runId" in item && item.runId && item.kind !== "lesson" && (
          <button className="tl-link" onClick={() => void openReport(item.runId!)}>
            {t("Relatório")}
          </button>
        )}
        {(item.kind === "pr" || item.kind === "pr.merged" || item.kind === "pr.reviewed") && (
          <a className="tl-link" href={item.url} target="_blank" rel="noreferrer">
            {t("Abrir no GitHub")}
          </a>
        )}
      </div>
    </li>
  );
}

export function TimelineView() {
  const project = useCurrentProject();
  const [days, setDays] = useState(() => Number(loadPref("malha.timeline.days") || 30));
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [data, setData] = useState<TimelineData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await bridge.timeline.list({ projectId: project?.id ?? null, days }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [project?.id, days]);
  useEffect(() => void load(), [load]);
  // Uma execução que termina aparece sem precisar atualizar
  useEffect(() => bridge.run.onEvent((e) => e.type === "run.finished" && void load()), [load]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.items ?? []).filter((i) => matches(i, filter) && (!q || JSON.stringify(i).toLowerCase().includes(q) || describeItem(i).text.toLowerCase().includes(q)));
  }, [data, filter, query]);
  const groups = useMemo(() => {
    const out: Array<{ key: string; label: string; items: TimelineItem[] }> = [];
    for (const i of shown) {
      const key = dayKey(i.at);
      const last = out[out.length - 1];
      if (last?.key === key) last.items.push(i);
      else out.push({ key, label: dayLabel(i.at), items: [i] });
    }
    return out;
  }, [shown]);

  const exportCsv = async () => {
    const csv = timelineCsv(shown, (i) => {
      const l = describeItem(i);
      return [l.text, l.who, l.meta].filter(Boolean).join(" · ");
    });
    const name = `linha-do-tempo-${(project?.name ?? "malha").toLowerCase().replace(/[^\w]+/g, "-")}-${new Date().toISOString().slice(0, 10)}.csv`;
    const path = await bridge.timeline.exportCsv(csv, name).catch((err: unknown) => {
      useUi.getState().notify({ kind: "error", text: String(err) });
      return null;
    });
    if (path) useUi.getState().notify({ kind: "info", text: t("Exportado em {path}", { path }) });
  };

  const totals = data?.totals;
  return (
    <main className="page timeline">
      <div className="page-inner">
        <header className="page-head">
          <div>
            <h1>{t("Linha do tempo")}</h1>
            <p className="muted">
              {project
                ? t("Tudo o que aconteceu em {name}: quem fez, o que decidiu e quanto custou.", { name: project.name })
                : t("Tudo o que aconteceu em todos os projetos: quem fez, o que decidiu e quanto custou.")}
            </p>
          </div>
          <div className="row">
            <div className="seg" role="group" aria-label={t("Período")}>
              {PERIODS().map((p) => (
                <button
                  key={p.days}
                  className={days === p.days ? "on" : ""}
                  onClick={() => {
                    savePref("malha.timeline.days", String(p.days));
                    setDays(p.days);
                  }}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <button onClick={() => void load()} disabled={loading} title={t("Atualizar")} aria-label={t("Atualizar")}>
              <RefreshCw size={14} aria-hidden />
            </button>
            <button onClick={() => void exportCsv()} disabled={!shown.length} title={t("Guarda o que está na tela numa planilha (CSV)")}>
              <Download size={14} aria-hidden /> {t("Exportar CSV")}
            </button>
          </div>
        </header>

        {totals && (
          <div className="tl-totals">
            <div>
              <strong>{totals.runs}</strong>
              <span>{totals.runs === 1 ? t("execução") : t("execuções")}</span>
              {totals.failed > 0 && <em>{totals.failed === 1 ? t("1 falhou") : t("{n} falharam", { n: totals.failed })}</em>}
            </div>
            <div>
              <strong>{usd(totals.costUsd)}</strong>
              <span>{t("gasto nas execuções")}</span>
            </div>
            <div>
              <strong>{totals.approvals}</strong>
              <span>{totals.approvals === 1 ? t("aprovação") : t("aprovações")}</span>
            </div>
            <div>
              <strong>{totals.corrections}</strong>
              <span>{totals.corrections === 1 ? t("correção sua") : t("correções suas")}</span>
            </div>
            <div>
              <strong>{totals.lessons}</strong>
              <span>{totals.lessons === 1 ? t("lição") : t("lições")}</span>
            </div>
            <div>
              <strong>{totals.shipped}</strong>
              <span>{t("entregas (merge, integração, PR)")}</span>
            </div>
          </div>
        )}

        <div className="tl-filters">
          <div className="seg" role="group" aria-label={t("Mostrar")}>
            {FILTERS().map((f) => (
              <button key={f.id} className={filter === f.id ? "on" : ""} onClick={() => setFilter(f.id)}>
                {f.label}
              </button>
            ))}
          </div>
          <input className="tl-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("Buscar (tarefa, agente, arquivo…)")} aria-label={t("Buscar")} />
        </div>

        {error && <p className="field-error">{error}</p>}
        {data && shown.length === 0 && (
          <div className="tl-empty">
            <Play size={18} aria-hidden />
            <p>{data.items.length === 0 ? t("Nada aconteceu neste período ainda. Execute um pipeline ou converse com um agente e aparece aqui.") : t("Nada com esse filtro.")}</p>
          </div>
        )}
        {groups.map((g) => (
          <section key={g.key} className="tl-day">
            <h2 className="tl-day-label">{g.label}</h2>
            <ul className="tl-list">
              {g.items.map((i) => (
                <Row key={i.id} item={i} />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </main>
  );
}
