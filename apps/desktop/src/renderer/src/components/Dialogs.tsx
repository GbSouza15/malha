import { Play } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { bridge } from "../lib/bridge";
import { currentValidation, stepValidation } from "../lib/commands";
import { t } from "../lib/i18n";
import { permissionAction } from "../lib/permission";
import { useAsksInChat } from "../lib/chatMode";
import { loadPref, savePref } from "../lib/prefs";
import { useEditor } from "../state/editor";
import { ModelSelect } from "./ModelSelect";
import { Markdown } from "./Markdown";
import { AttachButton, AttachmentChips, useAttachments } from "./Files";
import { asksOf, useRun } from "../state/run";
import { useActivities } from "../state/activities";
import { useLessons } from "../state/lessons";
import { currentProject } from "../state/projects";
import { useSettings } from "../state/settings";
import { useUi } from "../state/ui";

function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose?: () => void }) {
  useEffect(() => {
    if (!onClose) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

export function RunDialog() {
  const open = useUi((s) => s.runDialogOpen);
  const setOpen = useUi((s) => s.setRunDialog);
  const setProblems = useUi((s) => s.setProblems);
  const notify = useUi((s) => s.notify);
  const start = useRun((s) => s.start);
  const settings = useSettings((s) => s.settings);
  const setSettingsOpen = useUi((s) => s.setSettings);

  const [task, setTask] = useState(() => loadPref("malha.task"));
  const [cwd, setCwd] = useState(() => currentProject()?.repo ?? loadPref("malha.cwd"));
  const [model, setModel] = useState(() => loadPref("malha.model"));
  const [isolate, setIsolate] = useState(() => loadPref("malha.isolate", "1") === "1");
  const [busy, setBusy] = useState(false);
  const attach = useAttachments();
  const step = useUi((s) => s.runDialogStep);
  const stepNode = useEditor((s) => (step ? s.nodes.find((n) => n.id === step)?.data.spec : undefined));

  // Etapa sozinha: a tarefa começa com o que está escrito nela.
  useEffect(() => {
    if (!open) return;
    setTask(stepNode?.type === "agent" ? stepNode.systemPrompt : loadPref("malha.task"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, step]);

  if (!open) return null;

  // O nome da branch aparece em código no meio da frase.
  const isolateHint = t(
    "A pasta escolhida não muda: os agentes trabalham numa branch separada ({branch}) e você decide depois se integra. Precisa ser um repositório git com ao menos um commit; alterações não commitadas não entram.",
  ).split("{branch}");

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const res = step ? stepValidation(step) : currentValidation();
    if (!res.ok) {
      setOpen(false);
      setProblems(true);
      return notify({
        kind: "error",
        text: res.issues.length === 1 ? t("Corrija 1 problema antes de executar.") : t("Corrija {n} problemas antes de executar.", { n: res.issues.length }),
      });
    }
    setBusy(true);
    if (!step) savePref("malha.task", task);
    savePref("malha.cwd", cwd);
    savePref("malha.model", model);
    savePref("malha.isolate", isolate ? "1" : "0");
    const filePath = useEditor.getState().filePath;
    const ok = await start({ graph: res.graph, task, cwd, model: model.trim() || undefined, isolate, ...(attach.files.length ? { attachments: attach.files } : {}), ...(filePath ? { filePath } : {}) });
    setBusy(false);
    if (ok) {
      setOpen(false);
      attach.clear();
    }
    else notify({ kind: "error", text: useRun.getState().startError ?? t("Não foi possível iniciar a execução.") });
  };

  return (
    <Modal title={step ? t('Executar a etapa "{name}"', { name: stepNode?.label || step }) : t("Executar pipeline")} onClose={() => setOpen(false)}>
      <form onSubmit={(e) => void submit(e)} className="form">
        {settings && settings.provider === "api" && !settings.hasApiKey && (
          <p className="note" role="alert">
            {t("Falta a sua API key da Anthropic para os agentes rodarem.")}{" "}
            <button type="button" onClick={() => (setOpen(false), setSettingsOpen(true))}>
              {t("Abrir configurações")}
            </button>
          </p>
        )}
        <div className={`field attach-zone${attach.dragging ? " is-dragging" : ""}`} {...attach.dropProps}>
          <span className="field-label">{t("Tarefa")}</span>
          <textarea
            rows={5}
            value={task}
            autoFocus
            onChange={(e) => setTask(e.target.value)}
            onPaste={attach.onPaste}
            placeholder={t("O que os agentes devem fazer? Ex.: Crie slugify.js com testes.")}
            aria-label={t("Tarefa")}
          />
          <AttachmentChips files={attach.files} onRemove={attach.remove} />
          <div className="attach-row">
            <AttachButton onClick={attach.pick} />
            <span className="field-hint">{t("Arquivos e imagens vão para todos os agentes. Dá para colar (Ctrl+V) ou soltar aqui.")}</span>
          </div>
          <span className="field-hint">{step ? t("Só esta etapa roda: as ligações dela não são seguidas.") : t("Vai para a primeira etapa e é repassada ao longo do pipeline.")}</span>
        </div>
        <label className="field">
          <span className="field-label">{t("Pasta de trabalho")}</span>
          <div className="row">
            <input value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="C:\projetos\meu-app" spellCheck={false} />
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
          <span className="field-hint">{t("A pasta do projeto onde os agentes vão trabalhar.")}</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={isolate} onChange={(e) => setIsolate(e.target.checked)} />
          <span>
            <strong>{t("Isolar em um worktree git")}</strong>
            <span className="field-hint">
              {isolateHint[0]}
              <code>malha/run-…</code>
              {isolateHint[1]}
            </span>
          </span>
        </label>
        <div className="field">
          <span className="field-label">{t("Modelo desta execução")}</span>
          <ModelSelect value={model} onChange={setModel} emptyLabel={t("Padrão das configurações")} />
          <span className="field-hint">{t("Vale para os agentes que não escolheram um modelo próprio.")}</span>
        </div>
        <div className="modal-actions">
          <button type="button" onClick={() => setOpen(false)}>
            {t("Cancelar")}
          </button>
          <button type="submit" className="primary" disabled={busy || !task.trim() || !cwd.trim()}>
            <Play size={14} fill="currentColor" aria-hidden /> {t("Executar")}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** De qual execução é o pedido, quando não é a que está na tela. */
function OtherRun({ runId }: { runId: string }) {
  const shown = useRun((s) => s.runId);
  const name = useActivities((s) => s.list.find((r) => r.runId === runId)?.name);
  if (runId === shown || !name) return null;
  return <p className="note">{t("Pedido da execução “{name}”, que está rodando por trás.", { name })}</p>;
}

export function GateDialog() {
  const inChat = useAsksInChat();
  const all = useRun((s) => s.gates);
  const shown = useRun((s) => s.runId);
  const gates = asksOf({ runId: shown, gates: all, permissions: [] }, inChat).windowGates;
  const respond = useRun((s) => s.respondGate);
  const [comment, setComment] = useState("");
  const [lesson, setLesson] = useState(() => loadPref("malha.lesson.gate") === "1");
  const gate = gates[0];
  if (!gate) return null;

  const decide = async (approved: boolean, rework = false) => {
    const text = comment.trim();
    // A lição é guardada antes da resposta: reprovando, a execução termina logo depois
    if (gate.agent && !approved && lesson && text) await useLessons.getState().fromRun(gate.runId, gate.nodeId, text);
    void respond({ approved, comment: text || undefined, ...(rework ? { rework: true } : {}) }, gate);
    setComment("");
  };
  const toggleLesson = (on: boolean) => {
    savePref("malha.lesson.gate", on ? "1" : "0");
    setLesson(on);
  };

  if (gate.agent) {
    const out = gate.context as { text?: unknown } | null;
    const text = out && typeof out === "object" && typeof out.text === "string" ? out.text : null;
    return (
      <Modal title={t("Aprovar o trabalho de {name}", { name: gate.agent })}>
        <OtherRun runId={gate.runId} />
        {gates.length > 1 && (
          <p className="note">
            {gates.length === 2 ? t("Há mais 1 aprovação pendente em outros ramos.") : t("Há mais {n} aprovações pendentes em outros ramos.", { n: gates.length - 1 })}
          </p>
        )}
        <p className="muted">{t("{name} terminou. O fluxo só segue depois da sua decisão.", { name: gate.agent })}</p>
        <div className="gate-output">{text !== null ? <Markdown text={text} /> : <pre className="gate-context">{JSON.stringify(gate.context, null, 2)}</pre>}</div>
        <label className="field">
          <span className="field-label">{t("O que ajustar (para devolver a {name})", { name: gate.agent })}</span>
          <textarea rows={3} value={comment} onChange={(e) => setComment(e.target.value)} placeholder={t("Ex.: use mensagens de erro em inglês")} />
        </label>
        <label className="check lesson-check">
          <input type="checkbox" checked={lesson} onChange={(e) => toggleLesson(e.target.checked)} />
          <span>
            {t("Guardar como lição de {name}", { name: gate.agent })}
            <span className="field-hint">{t("Ele recebe este pedido como regra em todas as próximas vezes (dá para editar ou desligar na área Agentes).")}</span>
          </span>
        </label>
        <div className="modal-actions">
          <button className="danger" onClick={() => void decide(false)} title={t("Para a execução aqui")}>
            {t("Reprovar e parar")}
          </button>
          <button disabled={!comment.trim()} onClick={() => void decide(false, true)} title={t("Ele refaz com o seu pedido (conta como mais uma visita da etapa)")}>
            {t("Devolver com o pedido")}
          </button>
          <button className="primary" onClick={() => void decide(true)} autoFocus>
            {t("Aprovar e seguir")}
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={t("Aprovação: {name}", { name: gate.nodeId })}>
      <OtherRun runId={gate.runId} />
      {gates.length > 1 && (
        <p className="note">
          {gates.length === 2
            ? t("Há mais 1 aprovação pendente em outros ramos.")
            : t("Há mais {n} aprovações pendentes em outros ramos.", { n: gates.length - 1 })}
        </p>
      )}
      <p>{gate.prompt}</p>
      {gate.context !== undefined && gate.context !== null && (
        <details open>
          <summary>{t("Contexto (saída do nó anterior)")}</summary>
          <pre className="gate-context">{JSON.stringify(gate.context, null, 2)}</pre>
        </details>
      )}
      <label className="field">
        <span className="field-label">{t("Comentário (opcional)")}</span>
        <input value={comment} onChange={(e) => setComment(e.target.value)} />
      </label>
      <div className="modal-actions">
        <button className="danger" onClick={() => void decide(false)}>
          {t("Reprovar")}
        </button>
        <button className="primary" onClick={() => void decide(true)} autoFocus>
          {t("Aprovar")}
        </button>
      </div>
    </Modal>
  );
}

/** Um agente quer usar algo que não foi liberado: a run espera a resposta. */
export function PermissionDialog() {
  const inChat = useAsksInChat();
  const all = useRun((s) => s.permissions);
  const allGates = useRun((s) => s.gates);
  const shown = useRun((s) => s.runId);
  const { windowPermissions, windowGates } = asksOf({ runId: shown, gates: allGates, permissions: all }, inChat);
  const req = windowPermissions[0];
  const more = windowPermissions.length - 1;
  const respond = useRun((s) => s.respondPermission);
  const editorLabel = useEditor((s) => (req && req.runId === shown ? s.nodes.find((n) => n.id === req.nodeId)?.data.spec.label : undefined));
  const otherLabel = useActivities((s) => (req ? s.list.find((r) => r.runId === req.runId)?.labels[req.nodeId] : undefined));
  const label = req ? editorLabel || otherLabel || req.nodeId : "";
  // Um gate na tela tem a vez; o pedido aparece em seguida.
  if (!req || windowGates.length > 0) return null;

  return (
    <Modal title={t("{name} quer {action}", { name: label, action: permissionAction(req.tool) })}>
      <OtherRun runId={req.runId} />
      <p className="muted">{t("Isto não está marcado em “O que ele pode fazer”. A execução está pausada esperando você.")}</p>
      <pre className="permission-detail">{req.detail}</pre>
      {more > 0 && (
        <p className="note">
          {more === 1 ? t("Há mais 1 pedido esperando depois deste.") : t("Há mais {n} pedidos esperando depois deste.", { n: more })}
        </p>
      )}
      <div className="modal-actions">
        <button className="danger" onClick={() => void respond({ allow: false }, req)} autoFocus>
          {t("Negar")}
        </button>
        <span className="spacer" />
        <button onClick={() => void respond({ allow: true, always: true }, req)} title={t("Não pergunta de novo por exatamente isto até o fim desta execução")}>
          {t("Permitir sempre nesta execução")}
        </button>
        <button className="primary" onClick={() => void respond({ allow: true }, req)}>
          {t("Permitir")}
        </button>
      </div>
    </Modal>
  );
}
