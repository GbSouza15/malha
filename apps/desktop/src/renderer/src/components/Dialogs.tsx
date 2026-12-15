import { type ReactNode, useEffect, useState } from "react";
import { t } from "../lib/i18n";
import { permissionAction } from "../lib/permission";
import { loadPref, savePref } from "../lib/prefs";
import { Markdown } from "./Markdown";
import { asksOf, useRun } from "../state/run";
import { useActivities } from "../state/activities";
import { useLessons } from "../state/lessons";
import { QuestionCard } from "./QuestionCard";

// Aprovações e permissões de sessões que não estão na tela: as da sessão aberta aparecem dentro da conversa.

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

function OtherRun({ runId }: { runId: string }) {
  const shown = useRun((s) => s.runId);
  const name = useActivities((s) => s.list.find((r) => r.runId === runId)?.name);
  if (runId === shown || !name) return null;
  return <p className="note">{t("Pedido da execução “{name}”, que está rodando por trás.", { name })}</p>;
}

export function GateDialog() {
  const all = useRun((s) => s.gates);
  const shown = useRun((s) => s.runId);
  // As aprovações das tarefas agendadas esperam na tela Agendadas (e na bandeja), sem abrir janela por cima.
  const acts = useActivities((s) => s.list);
  const gates = asksOf({ runId: shown, gates: all, permissions: [] }, true).windowGates.filter((g) => !acts.some((r) => r.runId === g.runId && r.graphId.startsWith("agendada-")));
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
  const all = useRun((s) => s.permissions);
  const allGates = useRun((s) => s.gates);
  const shown = useRun((s) => s.runId);
  const { windowPermissions, windowGates } = asksOf({ runId: shown, gates: allGates, permissions: all }, true);
  const req = windowPermissions[0];
  const more = windowPermissions.length - 1;
  const respond = useRun((s) => s.respondPermission);
  const otherLabel = useActivities((s) => (req ? s.list.find((r) => r.runId === req.runId)?.labels[req.nodeId] : undefined));
  const label = req ? otherLabel || req.nodeId : "";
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

/** Um agente de outra execução fez perguntas de múltipla escolha: a run espera a resposta. */
export function QuestionDialog() {
  const all = useRun((s) => s.questions);
  const permissions = useRun((s) => s.permissions);
  const allGates = useRun((s) => s.gates);
  const shown = useRun((s) => s.runId);
  const { windowQuestions, windowGates, windowPermissions } = asksOf({ runId: shown, gates: allGates, permissions, questions: all }, true);
  const req = windowQuestions[0];
  const respond = useRun((s) => s.respondQuestion);
  const otherLabel = useActivities((s) => (req ? s.list.find((r) => r.runId === req.runId)?.labels[req.nodeId] : undefined));
  // Aprovações e permissões têm a vez; a pergunta aparece em seguida.
  if (!req || windowGates.length > 0 || windowPermissions.length > 0) return null;
  const who = otherLabel || req.nodeId;
  return (
    <Modal title={t("{name} precisa de uma resposta", { name: who })}>
      <OtherRun runId={req.runId} />
      <QuestionCard key={req.requestId} prompt={req} who={who} onAnswer={(a) => void respond(a, req)} />
    </Modal>
  );
}
