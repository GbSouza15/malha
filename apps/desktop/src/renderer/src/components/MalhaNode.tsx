import { Handle, Position, type NodeProps } from "@xyflow/react";
import { CircleCheck, CircleX, Maximize2, Play } from "lucide-react";
import { memo, useEffect, useMemo } from "react";
import { CHECK_LABEL } from "@malha/engine/check-report";
import { describeTrigger } from "../../../shared/triggers";
import { NODE_TYPE_LABEL, type FlowNode } from "../lib/flow";
import type { LiveLine, NodeRunStatus } from "../lib/runview";
import { useEditor } from "../state/editor";
import { useAgents } from "../state/agents";
import { useModels } from "../state/models";
import { EffortSelect } from "./EffortSelect";
import { useRun } from "../state/run";
import { useUi } from "../state/ui";
import { useUsage } from "../state/usage";
import { AgentAvatar } from "./cosmos/AgentAvatar";
import { NodeIcon } from "./icons";
import { FileList } from "./Files";
import { Markdown } from "./Markdown";
import { CopyButton } from "./Transcript";
import { outputText } from "../lib/transcript";
import { isReviewOutput } from "@malha/engine/review-loop";
import { NodeFan } from "./NodeFan";
import { t } from "../lib/i18n";

type Spec = FlowNode["data"]["spec"];

/** Etapas que trabalham de verdade viram uma "janela" com o que estão fazendo; as outras são compactas. */
const hasWindow = (type: Spec["type"]) => type === "agent" || type === "command" || type === "check" || type === "gate" || type === "chat";

/** "Testes, Tipos e Lint". */
const checkNames = (node: Extract<Spec, { type: "check" }>) => {
  const names = node.checks.map((c) => c.label?.trim() || t(CHECK_LABEL[c.kind]));
  return names.length > 1 ? t("{list} e {last}", { list: names.slice(0, -1).join(", "), last: names.at(-1)! }) : (names[0] ?? "");
};

function subtitle(node: Spec): string {
  switch (node.type) {
    case "agent":
      return node.role;
    case "command":
      return node.command;
    case "check":
      return checkNames(node);
    case "gate":
      return node.prompt ?? t("aguarda aprovação");
    case "router":
      return t("decide pelas condições");
    case "end":
      return node.outcome === "failure" ? t("termina com falha") : t("termina com sucesso");
    case "fork":
      return node.isolate ? t("ramos em worktrees isolados") : t("ramos na mesma pasta");
    case "join":
      return t("espera todos os ramos");
    case "chat":
      return t("conversa");
    case "trigger":
      return describeTrigger(node, t);
  }
}

/** O que a janela mostra antes de rodar: o que essa etapa vai fazer. */
function idleBody(node: Spec) {
  switch (node.type) {
    case "agent":
      return node.systemPrompt.trim() ? (
        <p className="win-idle">{node.systemPrompt.trim()}</p>
      ) : (
        <p className="win-idle is-empty">{t("Sem instruções ainda. Clique para escrever o que ele deve fazer.")}</p>
      );
    case "command":
      return (
        <p className="win-idle win-cmd">
          <span className="win-prompt">$</span> {node.command || "…"}
        </p>
      );
    case "check":
      return (
        <p className="win-idle">
          {node.compare
            ? t("Verifica {checks} e compara com o projeto antes das mudanças.", { checks: checkNames(node) })
            : t("Verifica {checks}.", { checks: checkNames(node) })}{" "}
          {node.failOn === "worse" && node.compare ? t("Reprova só se piorar.") : t("Reprova se algo falhar.")}
        </p>
      );
    case "gate":
      return <p className="win-idle">{node.prompt ?? t("Pausa e espera você aprovar para seguir.")}</p>;
    case "chat":
      return <ChatIdle node={node} />;
    default:
      return null;
  }
}

/** O que o chat faz com cada pedido: manda direto, ou escolhe quem da equipe chamar. */
function ChatIdle({ node }: { node: Extract<Spec, { type: "chat" }> }) {
  const edges = useEditor((s) => s.edges);
  const nodes = useEditor((s) => s.nodes);
  const team = useMemo(
    () => edges.filter((e) => e.source === node.id && e.data?.kind === "call").map((e) => nodes.find((n) => n.id === e.target)?.data.spec.label || e.target),
    [edges, nodes, node.id],
  );
  return (
    <p className="win-idle">
      {team.length
        ? t("Recebe os seus pedidos e decide quem chamar: {team}.", { team: team.join(", ") })
        : t("Recebe os seus pedidos e manda cada um para o próximo bloco.")}
      {node.instructions.trim() ? ` ${node.instructions.trim()}` : ""}
    </p>
  );
}

/** A etapa de agente: o que fazer, quem faz, com qual modelo, e rodar só ela. */
function AgentStep({ node }: { node: Extract<Spec, { type: "agent" }> }) {
  const updateNode = useEditor((s) => s.updateNode);
  const agents = useAgents((s) => s.agents);
  const claude = useModels((s) => s.list);
  const codex = useUsage((s) => s.plans?.codex.models);
  const setRunDialog = useUi((s) => s.setRunDialog);
  const profile = agents.find((a) => a.id === node.agentId);
  const provider = profile?.provider ?? node.provider ?? "claude";

  useEffect(() => {
    if (!claude && !useModels.getState().loading) void useModels.getState().load();
  }, [claude]);
  useEffect(() => {
    if (provider === "codex" && !codex) void useUsage.getState().loadPlans();
  }, [provider, codex]);

  const patch = (p: Record<string, unknown>) => updateNode(node.id, (s) => ({ ...s, ...p }) as Spec);
  const chooseAgent = (id: string) => {
    const a = agents.find((x) => x.id === id);
    patch(a ? { agentId: a.id, label: a.name, role: a.name, provider: undefined, model: undefined, effort: undefined } : { agentId: undefined, role: t("agente"), model: undefined, effort: undefined });
  };
  const models = provider === "codex" ? (codex ?? []).map((m) => ({ value: m.id, name: m.name })) : (claude?.models ?? []).map((m) => ({ value: m.value, name: m.name }));
  const known = !node.model || models.some((m) => m.value === node.model);

  return (
    <div className="agent-step nodrag nowheel">
      <textarea
        value={node.systemPrompt}
        onChange={(e) => patch({ systemPrompt: e.target.value })}
        placeholder={t("Diga ao agente o que fazer")}
        aria-label={t("O que o agente deve fazer")}
        spellCheck={false}
      />
      <div className="agent-step-row">
        <select value={node.agentId ?? ""} onChange={(e) => chooseAgent(e.target.value)} aria-label={t("Agente")} title={t("Chame um agente da área de Agentes, ou use um agente só desta etapa")}>
          <option value="">{t("Agente avulso")}</option>
          {node.agentId && !profile && <option value={node.agentId}>{t("(agente apagado)")}</option>}
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <select value={node.model ?? ""} onChange={(e) => patch({ model: e.target.value || undefined })} aria-label={t("Modelo")} title={t("Modelo desta etapa")}>
          <option value="">{profile ? t("Modelo do agente") : t("Modelo padrão")}</option>
          {!known && <option value={node.model}>{node.model}</option>}
          {models.map((m) => (
            <option key={m.value} value={m.value}>
              {m.name}
            </option>
          ))}
        </select>
      </div>
      {/* Esforço ao lado do botão: o bloco não cresce, e o botão ocupa a linha toda quando o modelo não tem esforço */}
      <div className="agent-step-row">
        <EffortSelect
          value={node.effort}
          onChange={(effort) => patch({ effort })}
          provider={provider}
          model={node.model ?? profile?.model}
          emptyLabel={profile?.effort ? t("Esforço do agente") : t("Esforço padrão")}
          compact
        />
        <button className="agent-step-run" onClick={() => setRunDialog(true, node.id)} title={t("Roda só esta etapa, sem seguir as ligações")}>
          {t("Executar etapa")} <Play size={12} aria-hidden />
        </button>
      </div>
    </div>
  );
}

/** O veredito da revisão com volta, à vista no topo do resultado. */
export function ReviewVerdict({ output, visit }: { output: unknown; visit?: number }) {
  if (!isReviewOutput(output)) return null;
  const v = visit ?? 1;
  const text = output.aprovado
    ? v <= 1
      ? t("Revisão aprovada · de primeira")
      : v === 2
        ? t("Revisão aprovada · 1 volta para correção")
        : t("Revisão aprovada · {n} voltas para correção", { n: v - 1 })
    : t("Revisão reprovada · {n}ª entrega", { n: v });
  return (
    <div className={`review-verdict ${output.aprovado ? "is-ok" : "is-bad"}`} role="status">
      {output.aprovado ? <CircleCheck size={14} aria-hidden /> : <CircleX size={14} aria-hidden />}
      {text}
    </div>
  );
}

/** O que o agente respondeu, inteiro, dentro do próprio bloco (rola com a roda do mouse). */
function AgentResult({ nodeId, lines }: { nodeId: string; lines: LiveLine[] }) {
  // Mantido evento a evento pelo store: o bloco só redesenha quando o resultado DELE muda.
  const last = useRun((s) => s.results[nodeId]);
  const result = useMemo(() => (last ? { ...last, text: last.state === "ok" ? outputText(last.output) : "" } : null), [last]);
  const setTranscript = useUi((s) => s.setTranscript);
  if (!result) return null;
  return (
    <div className={`win-result is-${result.state}`}>
      <div className="win-result-head">
        <span>{result.state === "running" ? t("Trabalhando") : result.state === "failed" ? t("Falhou") : t("Resultado")}</span>
        <span className="spacer" />
        {result.state === "ok" && result.text && <CopyButton text={result.text} label={t("Copiar a resposta")} />}
        <button
          className="icon-btn"
          onClick={() => setTranscript({ nodeId })}
          title={t("Ver a entrada, a resposta e as conversas desta etapa")}
          aria-label={t("Abrir a conversa desta etapa")}
        >
          <Maximize2 size={12} />
        </button>
      </div>
      <div className="win-result-body nodrag nowheel">
        {result.state === "running" ? (
          lines.length > 0 ? (
            <div className="win-log">
              {lines.map((l, i) => (
                <div key={i} className={`win-line is-${l.kind}`}>
                  {l.kind === "tool" && <span className="win-prompt">›</span>}
                  {l.text}
                </div>
              ))}
            </div>
          ) : (
            <p className="win-idle">{t("Começando…")}</p>
          )
        ) : result.state === "failed" ? (
          <p className="field-error">{result.error}</p>
        ) : (
          <>
            <ReviewVerdict output={result.output} visit={result.visit} />
            {result.text.trim() ? <Markdown text={result.text} /> : <p className="win-idle">{t("Sem texto na resposta.")}</p>}
            <FileList files={result.files} compact />
          </>
        )}
      </div>
    </div>
  );
}

const BADGE: Record<NodeRunStatus | "waiting", { text: string; cls: string }> = {
  running: { text: t("Trabalhando"), cls: "is-running" },
  waiting: { text: t("Esperando você"), cls: "is-waiting" },
  ok: { text: t("Pronto"), cls: "is-ok" },
  failed: { text: t("Falhou"), cls: "is-failed" },
  interrupted: { text: t("Parou"), cls: "is-stopped" },
};

const NO_LINES: LiveLine[] = [];

export const MalhaNode = memo(function MalhaNode({ id, data, selected, dragging }: NodeProps<FlowNode>) {
  const spec = data.spec;
  const isEntry = useEditor((s) => s.meta.entry === id);
  const status = useRun((s) => s.nodeStatus[id]);
  const lines = useRun((s) => s.tail[id] ?? NO_LINES);
  const waiting = useRun((s) => s.permissions.some((p) => p.nodeId === id) || s.gates.some((g) => g.nodeId === id));
  const state = status === "running" && waiting ? "waiting" : status;
  const badge = state ? BADGE[state] : undefined;
  const windowed = hasWindow(spec.type);
  const profile = useAgents((s) => (spec.type === "agent" && spec.agentId ? s.agents.find((a) => a.id === spec.agentId) : undefined));
  // O leque aparece com só esta etapa selecionada, parada, e nada aberto para editar.
  const alone = useEditor((s) => selected && s.nodes.reduce((k, n) => k + (n.selected ? 1 : 0), 0) === 1 && !s.edges.some((e) => e.selected));
  const editingOpen = useUi((s) => s.editing !== null || s.pipelinePanelOpen);
  const tool = useUi((s) => s.canvasTool);
  const hasResult = useRun((s) => s.hasInput[id] === true);
  const runActive = useRun((s) => s.status === "running");
  const ui = useUi.getState;

  return (
    <div className={`node node-${spec.type}${windowed ? " is-window" : ""}${selected ? " is-selected" : ""}${state ? ` st-${state}` : ""}`}>
      {spec.type !== "trigger" && <Handle type="target" position={Position.Left} />}
      {isEntry && (
        <span className="node-entry" title={t("Etapa de entrada: o pipeline começa aqui")}>
          <Play size={9} fill="currentColor" aria-hidden /> {t("início")}
        </span>
      )}
      <div className="win-bar">
        {profile ? <AgentAvatar icon={profile.icon} size={24} working={status === "running"} /> : <NodeIcon type={spec.type} size={14} />}
        <span className="win-title">{spec.label || spec.id}</span>
        {spec.type === "agent" && spec.approval && (
          <span className="win-tag" title={t("O trabalho dele passa pela sua aprovação antes de o fluxo seguir")}>
            {t("Aprovação")}
          </span>
        )}
        {spec.type === "agent" && spec.review && (
          <span className="win-tag win-tag-review" title={t("Revisa e devolve para correção quando reprova")}>
            {t("Revisão")}
          </span>
        )}
        {spec.type === "agent" && (spec.sonar ?? profile?.sonar) && (
          <span className="win-tag" title={(spec.sonar ?? profile?.sonar) === "analyze" ? t("Analisa no SonarQube antes e usa o que ele aponta") : t("Usa o que o SonarQube aponta")}>
            Sonar
          </span>
        )}
        {badge ? (
          <span className={`win-badge ${badge.cls}`}>
            {(state === "running" || state === "waiting") && <span className="win-pulse" aria-hidden />}
            {badge.text}
          </span>
        ) : (
          <span className="win-kind">{NODE_TYPE_LABEL[spec.type]}</span>
        )}
      </div>
      {spec.type === "agent" ? (
        <>
          <div className="win-body">
            <AgentStep node={spec} />
          </div>
          <AgentResult nodeId={id} lines={lines} />
        </>
      ) : windowed ? (
        <div className="win-body">
          {lines.length > 0 ? (
            <div className="win-log">
              {lines.map((l, i) => (
                <div key={i} className={`win-line is-${l.kind}${l.text.startsWith("✗") ? " is-fail" : l.text.startsWith("✓") ? " is-pass" : ""}`}>
                  {l.kind === "tool" && <span className="win-prompt">›</span>}
                  {l.text}
                </div>
              ))}
            </div>
          ) : status === "running" && spec.type !== "gate" ? (
            <p className="win-idle">{t("Começando…")}</p>
          ) : (
            idleBody(spec)
          )}
        </div>
      ) : (
        <div className="win-sub" title={subtitle(spec)}>
          {subtitle(spec)}
        </div>
      )}
      {spec.type !== "end" && <Handle type="source" position={Position.Right} />}
      <NodeFan
        nodeId={id}
        label={spec.label || spec.id}
        visible={!!alone && !dragging && !editingOpen && (tool === "hand" || tool === "select")}
        isEntry={isEntry}
        isAgent={spec.type === "agent"}
        hasResult={hasResult}
        running={runActive}
        onEdit={() => ui().setEditing({ kind: "node", id })}
        onRunStep={() => ui().setRunDialog(true, id)}
        onConversation={() => ui().setTranscript({ nodeId: id })}
        onEntry={() => useEditor.getState().setEntry(id)}
        onDuplicate={() => useEditor.getState().duplicateNode(id)}
      />
    </div>
  );
});
