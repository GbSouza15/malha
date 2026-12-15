import { createContext, useContext, useState } from "react";
import { t } from "../lib/i18n";
import { permissionAction } from "../lib/permission";
import { asksOf, useRun } from "../state/run";
import { QuestionCard } from "./QuestionCard";

/** O nome de cada agente da conversa (pelo id da etapa), para os pedidos de permissão e as respostas. */
export const ChatLabels = createContext<Record<string, string> | null>(null);

/** Pedidos de permissão e de aprovação aparecem na conversa, no lugar das janelas. */
export function Asks() {
  const labels = useContext(ChatLabels) ?? {};
  const permission = useRun((s) => asksOf(s, true).chatPermission);
  const gate = useRun((s) => asksOf(s, true).chatGate);
  const question = useRun((s) => asksOf(s, true).chatQuestion);
  const respondQuestion = useRun((s) => s.respondQuestion);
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
        <strong>
          <span className="chat-ask-dot" aria-hidden />
          {t("{name} pede a sua aprovação", { name: labels[gate.nodeId] ?? gate.nodeId })}
        </strong>
        <p>{gate.prompt}</p>
        <input value={comment} onChange={(e) => setComment(e.target.value)} placeholder={t("Comentário (opcional)")} aria-label={t("Comentário")} />
        <div className="row">
          <button className="ask-yes" onClick={() => decide(true)}>
            {t("Aprovar")}
          </button>
          <span className="spacer" />
          <button className="danger" onClick={() => decide(false)}>
            {t("Reprovar")}
          </button>
        </div>
      </div>
    );
  }
  if (!permission) {
    if (!question) return null;
    return <QuestionCard key={question.requestId} prompt={question} who={labels[question.nodeId] ?? question.nodeId} onAnswer={(a) => void respondQuestion(a, question)} />;
  }
  return (
    <div className="chat-ask" role="alertdialog" aria-label={t("Permissão pedida")}>
      <strong>
        <span className="chat-ask-dot" aria-hidden />
        {t("{name} quer {action}", { name: labels[permission.nodeId] ?? permission.nodeId, action: permissionAction(permission.tool) })}
      </strong>
      <pre className="permission-detail">{permission.detail}</pre>
      <div className="row">
        <button className="ask-yes" onClick={() => void respondPermission({ allow: true }, permission)}>
          {t("Permitir")}
        </button>
        <button onClick={() => void respondPermission({ allow: true, always: true }, permission)} title={t("Não pergunta de novo por exatamente isto até o fim deste pedido")}>
          {t("Sempre neste pedido")}
        </button>
        <span className="spacer" />
        <button className="danger" onClick={() => void respondPermission({ allow: false }, permission)}>
          {t("Negar")}
        </button>
      </div>
    </div>
  );
}
