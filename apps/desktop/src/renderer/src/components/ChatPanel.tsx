import { CircleAlert, FileText, FolderOpen, GitBranch, MessagesSquare, PanelRightClose, Plus, Send, Square } from "lucide-react";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { ChatMessage } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { useChatMode } from "../lib/chatMode";
import { isCallEdge } from "../lib/flow";
import { t } from "../lib/i18n";
import { tokensDetail, tokensText } from "../lib/tokens";
import { isLoginError } from "../../../shared/claudeLogin";
import { ClaudeLoginButton } from "./ClaudeLogin";
import { permissionAction } from "../lib/permission";
import { loadPref, savePref } from "../lib/prefs";
import { useChat } from "../state/chat";
import { useLibrary } from "../state/library";
import { useProjects } from "../state/projects";
import { useEditor } from "../state/editor";
import { asksOf, useRun } from "../state/run";
import { useUi } from "../state/ui";
import { AttachButton, AttachmentChips, FileList, useAttachments } from "./Files";
import { Markdown } from "./Markdown";

const usd = (n: number) => t("US$ {value}", { value: n < 0.01 && n > 0 ? n.toFixed(4) : n.toFixed(2) });
const seconds = (ms: number) => (ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.max(1, Math.round(ms / 1000))} s`);

/** Nomes dos blocos quando a conversa não é do pipeline aberto (a de um agente). */
export const ChatLabels = createContext<Record<string, string> | null>(null);

/** Nome de cada bloco, para as etapas e os pedidos de permissão. */
function useLabels(): Record<string, string> {
  const nodes = useEditor((s) => s.nodes);
  const given = useContext(ChatLabels);
  return useMemo(() => given ?? Object.fromEntries(nodes.map((n) => [n.id, n.data.spec.label?.trim() || n.id])), [nodes, given]);
}

/** Quem atende os pedidos: o bloco ligado ao chat (direto) ou a equipe que ele pode chamar. */
function useTeam(): string[] {
  const labels = useLabels();
  const edges = useEditor((s) => s.edges);
  const chatId = useEditor((s) => s.nodes.find((n) => n.data.spec.type === "chat")?.id);
  return useMemo(() => edges.filter((e) => e.source === chatId).map((e) => labels[e.target] ?? e.target), [edges, chatId, labels]);
}

export async function openReport(runId: string, labels: Record<string, string> | null) {
  const run = useRun.getState();
  run.openHistorical(await bridge.history.events(runId));
  useUi.getState().setReport(true, labels);
}

function Message({ m }: { m: ChatMessage }) {
  const labels = useContext(ChatLabels);
  if (m.role === "user") {
    return (
      <div className="chat-msg is-user">
        {m.text}
        <FileList files={m.attachments ?? []} compact />
      </div>
    );
  }
  const failed = m.status === "failed" || m.status === "cancelled";
  return (
    <div className={`chat-msg is-reply${failed ? " is-failed" : ""}`}>
      <Markdown className="chat-text" text={m.text} />
      <FileList files={m.attachments ?? []} />
      {m.steps && m.steps.length > 0 && (
        <ul className="chat-steps" aria-label={t("Quem trabalhou neste pedido")}>
          {m.steps.map((s, i) => (
            <li key={i} className={s.ok ? "" : "is-failed"} title={s.calledBy ? t("chamado por {name}", { name: s.calledBy }) : undefined}>
              {s.label}
              {s.calledBy ? <span className="muted"> ← {s.calledBy}</span> : null}
              <span className="muted">
                {" "}
                · {seconds(s.durationMs)}
                {s.files ? ` · ${s.files > 1 ? t("{n} arquivos", { n: s.files }) : t("1 arquivo")}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
      {failed && isLoginError(m.text) && (
        <div className="chat-login">
          <ClaudeLoginButton />
        </div>
      )}
      <div className="chat-meta">
        {failed && <CircleAlert size={13} aria-label={m.status === "cancelled" ? t("interrompido") : t("falhou")} />}
        {m.costUsd > 0 ? <span title={t("Estimativa pelo preço da API. Na assinatura, o que conta são os limites do plano.")}>{usd(m.costUsd)}</span> : <span title={t("Sem custo por mensagem: conta nos limites do plano")}>{t("na assinatura")}</span>}
        {m.usage && <span title={tokensDetail(m.usage)}>· {tokensText(m.usage)}</span>}
        {m.calls ? <span>· {m.calls > 1 ? t("{n} chamadas entre agentes", { n: m.calls }) : t("1 chamada entre agentes")}</span> : null}
        {m.runId && (
          <button className="link-btn" onClick={() => void openReport(m.runId!, labels)}>
            <FileText size={12} aria-hidden /> {t("Relatório")}
          </button>
        )}
      </div>
    </div>
  );
}

/** O pedido em andamento: quem está trabalhando agora e o que está fazendo. */
function Working() {
  const labels = useLabels();
  const nodeStatus = useRun((s) => s.nodeStatus);
  const tail = useRun((s) => s.tail);
  const costUsd = useRun((s) => s.costUsd);
  const usage = useRun((s) => s.usage);
  const running = Object.entries(nodeStatus)
    .filter(([, st]) => st === "running")
    .map(([id]) => id);
  return (
    <div className="chat-working" aria-live="polite">
      <span className="live-dot" aria-hidden />
      <div>
        {running.length === 0 ? (
          <strong>{t("Começando…")}</strong>
        ) : (
          running.map((id) => (
            <div key={id}>
              <strong>{labels[id] ?? id}</strong>
              <span className="muted"> {tail[id]?.at(-1)?.text ?? t("trabalhando…")}</span>
            </div>
          ))
        )}
        {costUsd > 0 && <span className="muted chat-working-cost">{t("{cost} até agora", { cost: usd(costUsd) })}</span>}
        {usage && (
          <span className="muted chat-working-cost" title={tokensDetail(usage)}>
            {tokensText(usage)}
          </span>
        )}
      </div>
    </div>
  );
}

/** Pedidos de permissão e de aprovação aparecem na conversa, no lugar das janelas. */
export function Asks() {
  const labels = useLabels();
  const permission = useRun((s) => asksOf(s, true).chatPermission);
  const gate = useRun((s) => asksOf(s, true).chatGate);
  const respondPermission = useRun((s) => s.respondPermission);
  const respondGate = useRun((s) => s.respondGate);
  const [comment, setComment] = useState("");

  if (gate) {
    const decide = (approved: boolean) => {
      void respondGate({ approved, comment: comment.trim() || undefined }, gate);
      setComment("");
    };
    return (
      <div className="chat-ask" role="alertdialog" aria-label={t("Aprovação pedida")}>
        <strong>{t("{name} pede a sua aprovação", { name: labels[gate.nodeId] ?? gate.nodeId })}</strong>
        <p>{gate.prompt}</p>
        <input value={comment} onChange={(e) => setComment(e.target.value)} placeholder={t("Comentário (opcional)")} aria-label={t("Comentário")} />
        <div className="row">
          <button className="danger" onClick={() => decide(false)}>
            {t("Reprovar")}
          </button>
          <button className="primary" onClick={() => decide(true)}>
            {t("Aprovar")}
          </button>
        </div>
      </div>
    );
  }
  if (!permission) return null;
  return (
    <div className="chat-ask" role="alertdialog" aria-label={t("Permissão pedida")}>
      <strong>{t("{name} quer {action}", { name: labels[permission.nodeId] ?? permission.nodeId, action: permissionAction(permission.tool) })}</strong>
      <pre className="permission-detail">{permission.detail}</pre>
      <div className="row">
        <button className="danger" onClick={() => void respondPermission({ allow: false }, permission)}>
          {t("Negar")}
        </button>
        <button onClick={() => void respondPermission({ allow: true, always: true }, permission)} title={t("Não pergunta de novo por exatamente isto até o fim deste pedido")}>
          {t("Sempre neste pedido")}
        </button>
        <button className="primary" onClick={() => void respondPermission({ allow: true }, permission)}>
          {t("Permitir")}
        </button>
      </div>
    </div>
  );
}

/** O texto de ajuda do worktree, partido onde entra o nome da branch (em <code>). */
const isolateHint = t("Tudo o que for feito na conversa fica numa branch separada ({branch}), com um commit por etapa. No fim, você integra ou descarta.").split("{branch}");

/** O projeto do pipeline aberto: o que ele foi salvo nele ou, sem isso, o projeto selecionado na barra lateral. */
function usePipelineProject() {
  const filePath = useEditor((s) => s.filePath);
  const items = useLibrary((s) => s.items);
  const list = useProjects((s) => s.list);
  const currentId = useProjects((s) => s.currentId);
  const saved = filePath ? items.find((i) => i.path.toLowerCase() === filePath.toLowerCase())?.projectId : undefined;
  return list.find((p) => p.id === (saved ?? currentId)) ?? null;
}

function NewConversation() {
  const mode = useChatMode();
  const team = useTeam();
  const create = useChat((s) => s.create);
  const project = usePipelineProject();
  // Com projeto, a pasta é a dele (não precisa digitar de novo); "outra pasta" é exceção, para um teste.
  const [other, setOther] = useState(false);
  const [typed, setCwd] = useState(() => loadPref("malha.cwd"));
  const cwd = project && !other ? project.repo : typed;
  const [isolate, setIsolate] = useState(() => loadPref("malha.isolate", "1") === "1");
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    if (!project || other) savePref("malha.cwd", cwd);
    savePref("malha.isolate", isolate ? "1" : "0");
    await create(cwd.trim(), isolate);
    setBusy(false);
  };
  return (
    <div className="chat-new">
      <p className="muted">
        {team.length === 0
          ? t("Ligue o chat a quem vai atender os pedidos.")
          : mode === "team"
            ? t("Você pede e o chat decide quem chamar: {team}.", { team: team.join(", ") })
            : t("Cada pedido vai direto para {name} e segue o fluxo desenhado.", { name: team[0]! })}
      </p>
      {project && !other ? (
        <div className="field">
          <span className="field-label">{t("Pasta")}</span>
          <span className="chat-folder" title={project.repo}>
            <FolderOpen size={13} aria-hidden /> <code>{project.repo}</code>
          </span>
          <span className="field-hint">
            {t("A do projeto {name}. Para mudar de vez, mude no projeto.", { name: project.name })}{" "}
            <button type="button" className="link-btn" onClick={() => setOther(true)}>
              {t("Usar outra pasta só nesta conversa")}
            </button>
          </span>
        </div>
      ) : (
      <label className="field">
        <span className="field-label">{t("Pasta do projeto")}</span>
        <div className="row">
          <input value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder={t("C:\\projetos\\meu-app")} spellCheck={false} />
          <button
            type="button"
            onClick={async () => {
              const dir = await bridge.pickDirectory();
              if (dir) setCwd(dir);
            }}
          >
            {t("Escolher…")}
          </button>
        </div>
        {project && (
          <span className="field-hint">
            <button type="button" className="link-btn" onClick={() => setOther(false)}>
              {t("Voltar para a pasta do projeto")}
            </button>
          </span>
        )}
      </label>
      )}
      <label className="check">
        <input type="checkbox" checked={isolate} onChange={(e) => setIsolate(e.target.checked)} />
        <span>
          <strong>{t("Isolar a conversa em um worktree git")}</strong>
          <span className="field-hint">
            {isolateHint[0]}
            <code>malha/chat-…</code>
            {isolateHint[1]}
          </span>
        </span>
      </label>
      <button className="primary" disabled={busy || !cwd.trim() || team.length === 0} onClick={() => void start()}>
        <MessagesSquare size={14} aria-hidden /> {t("Começar conversa")}
      </button>
    </div>
  );
}

function Composer() {
  const current = useChat((s) => s.current);
  const busy = useChat((s) => s.busy);
  const send = useChat((s) => s.send);
  const cancel = useChat((s) => s.cancel);
  const [text, setText] = useState("");
  const attach = useAttachments();
  const closed = current !== null && current.state !== "active";

  const submit = async () => {
    if (!text.trim() || busy || closed) return;
    const ok = await send(text, loadPref("malha.model").trim() || undefined, attach.files);
    if (ok) {
      setText("");
      attach.clear();
    }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  };

  if (closed) {
    return (
      <p className="note chat-closed">
        {current?.state === "integrated"
          ? t("Esta conversa foi integrada. Comece outra para continuar.")
          : t("Esta conversa foi descartada. Comece outra para continuar.")}
      </p>
    );
  }
  return (
    <div className={`chat-composer attach-zone${attach.dragging ? " is-dragging" : ""}`} {...attach.dropProps}>
      <AttachmentChips files={attach.files} onRemove={attach.remove} />
      <textarea
        rows={3}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
        onPaste={attach.onPaste}
        placeholder={t("Peça o que precisa… (Enter envia, Shift+Enter quebra a linha)")}
        aria-label={t("Mensagem")}
      />
      <AttachButton onClick={attach.pick} label="" />
      {busy ? (
        <button className="danger" onClick={() => void cancel()} title={t("Interrompe o pedido em andamento")}>
          <Square size={12} fill="currentColor" aria-hidden /> {t("Parar")}
        </button>
      ) : (
        <button className="primary" disabled={!text.trim()} onClick={() => void submit()}>
          <Send size={14} aria-hidden /> {t("Enviar")}
        </button>
      )}
    </div>
  );
}

/** A conversa em si: escolha da conversa, mensagens, andamento e caixa de texto. */
export function ChatBody({ empty, hint, onClose }: { empty?: ReactNode; hint: string; onClose?: () => void }) {
  const conversations = useChat((s) => s.conversations);
  const current = useChat((s) => s.current);
  const messages = useChat((s) => s.messages);
  const busy = useChat((s) => s.busy);
  const autoStart = useChat((s) => s.autoStart);
  const select = useChat((s) => s.select);
  const act = useChat((s) => s.act);
  const reveal = useChat((s) => s.reveal);
  const endRef = useRef<HTMLDivElement>(null);
  const asking = useRun((s) => !!asksOf(s, true).chatGate || !!asksOf(s, true).chatPermission);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length, busy, asking]);

  const confirmAct = (kind: "integrate" | "discard") => {
    if (!current?.branch) return;
    const ok = window.confirm(
      kind === "integrate"
        ? t(
            "Mesclar a branch \"{branch}\" na branch atual de:\n{cwd}\n\nTudo o que foi feito nesta conversa passa a fazer parte do seu repositório. O worktree será removido e a conversa termina.",
            { branch: current.branch, cwd: current.cwd },
          )
        : t("Apagar o worktree e a branch \"{branch}\"?\n\nTudo o que foi feito nesta conversa será perdido.", { branch: current.branch }),
    );
    if (ok) void act(kind);
  };

  return (
    <>
      <header className="chat-head">
        <div className="chat-head-row">
          <MessagesSquare size={16} aria-hidden />
          {conversations.length > 0 ? (
            <select
              className="chat-select"
              value={current?.id ?? ""}
              onChange={(e) => void select(e.target.value || null)}
              disabled={busy}
              aria-label={t("Conversa")}
            >
              <option value="">{t("Nova conversa…")}</option>
              {conversations.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                  {c.state !== "active" ? ` (${c.state === "integrated" ? t("integrada") : t("descartada")})` : ""}
                </option>
              ))}
            </select>
          ) : (
            <strong className="chat-title">{t("Conversa")}</strong>
          )}
          {current && (
            <button className="icon-btn" disabled={busy} onClick={() => void select(null)} title={t("Começar outra conversa")} aria-label={t("Nova conversa")}>
              <Plus size={16} />
            </button>
          )}
          {onClose && (
            <button className="icon-btn chat-close" onClick={onClose} title={t("Esconder a conversa (ela continua salva)")} aria-label={t("Esconder a conversa")}>
              <PanelRightClose size={16} />
            </button>
          )}
        </div>
        {current && (
          <div className="chat-head-row chat-sub">
            <span className="muted" title={current.workCwd}>
              {current.branch ? (
                <>
                  <GitBranch size={12} aria-hidden /> <code>{current.branch}</code>
                </>
              ) : (
                current.cwd
              )}
            </span>
            <span className="spacer" />
            {current.costUsd > 0 && <span className="muted">{t("total {cost}", { cost: usd(current.costUsd) })}</span>}
          </div>
        )}
        {current && current.state === "active" && messages.length > 0 && (
          <div className="chat-head-row chat-actions">
            <button disabled={busy} onClick={() => void reveal()}>
              <FolderOpen size={13} aria-hidden /> {t("Abrir pasta")}
            </button>
            <span className="spacer" />
            {current.branch && (
              <>
                <button className="danger" disabled={busy} onClick={() => confirmAct("discard")}>
                  {t("Descartar")}
                </button>
                <button className="primary" disabled={busy} onClick={() => confirmAct("integrate")} title={t("Mescla a branch da conversa na sua branch atual")}>
                  {t("Integrar")}
                </button>
              </>
            )}
          </div>
        )}
      </header>

      {!current && !autoStart ? (
        empty
      ) : (
        <>
          <div className="chat-log" role="log">
            {messages.length === 0 && !busy && <p className="muted chat-empty">{hint}</p>}
            {messages.map((m) => (
              <Message key={m.seq} m={m} />
            ))}
            {busy && <Working />}
            {busy && <Asks />}
            <div ref={endRef} />
          </div>
          <Composer />
        </>
      )}
    </>
  );
}

/** Painel do modo conversa: aparece quando o pipeline tem um bloco de chat. */
export function ChatPanel() {
  const mode = useChatMode();
  const graphId = useEditor((s) => s.meta.id);
  // Sem ligação "pode chamar" o modo é direto; com, o chat coordena (só para o texto de ajuda).
  const hasCalls = useEditor((s) => s.edges.some(isCallEdge));
  const hidden = useUi((s) => s.chatHidden);

  useEffect(() => {
    if (mode) void useChat.getState().open(graphId);
  }, [mode, graphId]);

  if (!mode || hidden) return null;
  return (
    <aside className="chatpanel" aria-label={t("Conversa")}>
      <ChatBody
        onClose={() => useUi.getState().setChatHidden(true)}
        empty={<NewConversation />}
        hint={`${hasCalls ? t("Peça o que precisa: o chat decide quem da equipe chamar.") : t("Peça o que precisa: o pedido segue o fluxo desenhado.")} ${t("Os agentes lembram do que foi feito nesta conversa.")}`}
      />
    </aside>
  );
}
