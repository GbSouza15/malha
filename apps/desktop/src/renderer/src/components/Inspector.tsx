import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { REVIEW_DEFAULT_ROUNDS, REVIEW_MAX_ROUNDS, type AgentNode, type GraphNode } from "@malha/graph-schema";
import {
  conditionValueType,
  describeCondition,
  edgePriority,
  NODE_TYPE_HINT,
  NODE_TYPE_LABEL,
  parseConditionValue,
  type ConditionValueType,
  type EdgeCondition,
  type FlowEdge,
  type FlowNode,
} from "../lib/flow";
import { Hand, SlidersHorizontal, Spline, X, Zap, GraduationCap } from "lucide-react";
import { useAgents } from "../state/agents";
import { SonarAgentField } from "./SonarSetup";
import { useEditor } from "../state/editor";
import { useUi } from "../state/ui";
import { NodeIcon } from "./icons";
import { ModelSelect } from "./ModelSelect";
import { EffortSelect } from "./EffortSelect";
import { OutputFieldsField } from "./OutputFieldsField";
import { ChecksField } from "./ChecksField";
import { FIELD_TYPE_LABEL, outputFieldsOf } from "../lib/outputFields";
import { ToolsField } from "./ToolsField";
import { NodeRunDetails, useNodeVisits } from "./NodeRunDetails";
import { useChatMode } from "../lib/chatMode";
import { TriggerFields } from "./TriggersView";
import { t } from "../lib/i18n";
import { LessonsEditor } from "./LessonsEditor";
import { McpPicker } from "./McpView";
import { lessonKey } from "../../../shared/lessons";
import { useLibrary } from "../state/library";
import { useProjects } from "../state/projects";

// ── Campos reutilizáveis ────────────────────────────────────────────────

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

/** Número com rascunho local: permite apagar e redigitar sem o valor "pular" de volta. */
function NumberField({
  value,
  onCommit,
  optional,
  min = 1,
  step = 1,
  placeholder,
}: {
  value: number | undefined;
  onCommit: (n: number | undefined) => void;
  optional?: boolean;
  min?: number;
  step?: number;
  placeholder?: string;
}) {
  const show = (v: number | undefined) => (v === undefined ? "" : String(v));
  const [draft, setDraft] = useState(show(value));
  useEffect(() => setDraft(show(value)), [value]);
  return (
    <input
      type="number"
      value={draft}
      min={min}
      step={step}
      placeholder={placeholder}
      onChange={(e) => {
        setDraft(e.target.value);
        if (e.target.value === "") {
          if (optional) onCommit(undefined);
          return;
        }
        const n = Number(e.target.value);
        if (Number.isFinite(n)) onCommit(n);
      }}
      onBlur={() => setDraft(show(value))}
    />
  );
}

/** O id é referenciado por arestas; só renomeia ao confirmar (Enter/blur), com validação. */
function IdField({ id, onRename }: { id: string; onRename: (next: string) => string | null }) {
  const [draft, setDraft] = useState(id);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setDraft(id), [id]);
  const commit = () => {
    const err = onRename(draft);
    setError(err);
    if (err) setDraft(id);
  };
  return (
    <Field label={t("Identificador")} hint={t("Nome interno, usado nas ligações e no histórico. Renomear atualiza as referências.")}>
      <input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        spellCheck={false}
      />
      {error && <span className="field-error">{error}</span>}
    </Field>
  );
}

/** JSON livre (ex.: JSON Schema): só grava quando é um objeto JSON válido; vazio = sem valor. */
function JsonObjectField({
  value,
  onCommit,
}: {
  value: Record<string, unknown> | undefined;
  onCommit: (v: Record<string, unknown> | undefined) => void;
}) {
  const [text, setText] = useState(value ? JSON.stringify(value, null, 2) : "");
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <textarea
        rows={8}
        className="mono"
        value={text}
        spellCheck={false}
        placeholder='{ "type": "object", "properties": { … } }'
        onChange={(e) => {
          const v = e.target.value;
          setText(v);
          if (!v.trim()) {
            setError(null);
            return onCommit(undefined);
          }
          try {
            const parsed: unknown = JSON.parse(v);
            if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(t("precisa ser um objeto JSON"));
            setError(null);
            onCommit(parsed as Record<string, unknown>);
          } catch (err) {
            setError(err instanceof Error ? err.message : t("JSON inválido"));
          }
        }}
      />
      {error && <span className="field-error">{t("JSON inválido: {error}", { error })}</span>}
    </>
  );
}

/** Limite de passos (`maxTurns`) em linguagem do dia a dia. */
const TURN_PRESETS: Array<[number, string]> = [
  [10, t("Tarefa curta: até 10 passos")],
  [30, t("Tarefa média: até 30 passos")],
  [100, t("Tarefa longa: até 100 passos")],
];

/** Sem limite, uma das opções prontas ou um número escolhido pelo usuário ("Personalizado"). */
function TurnsField({ value, onChange }: { value: number | undefined; onChange: (n: number | undefined) => void }) {
  const isPreset = (n: number | undefined) => n === undefined || TURN_PRESETS.some(([p]) => p === n);
  const [custom, setCustom] = useState(!isPreset(value));
  return (
    <>
      <select
        value={custom ? "custom" : value === undefined ? "" : String(value)}
        onChange={(e) => {
          const v = e.target.value;
          if (v === "custom") {
            setCustom(true);
            if (value === undefined) onChange(50);
            return;
          }
          setCustom(false);
          onChange(v ? Number(v) : undefined);
        }}
      >
        <option value="">{t("Sem limite")}</option>
        {TURN_PRESETS.map(([n, label]) => (
          <option key={n} value={n}>
            {label}
          </option>
        ))}
        <option value="custom">{t("Personalizado…")}</option>
      </select>
      {custom && (
        <div className="turns-custom">
          <span>{t("Até")}</span>
          <NumberField value={value} onCommit={onChange} />
          <span>{t("passos")}</span>
        </div>
      )}
    </>
  );
}

const MODE_HINT: Record<string, string> = {
  manual: t("Faz sozinho só o que estiver marcado abaixo. Para o resto (fazer commit, instalar algo, rodar um comando…) a execução pausa e você permite ou nega."),
  auto: t("Faz tudo sem perguntar: edita e apaga arquivos, roda qualquer comando (instalar, commit…) e acessa a internet. Ao executar, deixe “Isolar em um worktree git” marcado para poder descartar o que ele fez."),
};

/** Modos que vêm de modelos prontos ou de versões anteriores; a tela só oferece Me perguntar e Automático. */
const OTHER_MODE: Record<string, string> = {
  dontAsk: t("Negar sem perguntar"),
  acceptEdits: t("Aceitar edições de arquivo"),
  plan: t("Só planejar"),
};


// ── Revisão com volta ──────────────────────────────────────────────────

/**
 * Revisor que devolve: escolher quem corrige e quantas voltas, sem bloco de decisão nem perguntas. A ligação de volta
 * aparece sozinha no canvas; aprovou, segue pelas ligações (ou termina com o relatório).
 */
function ReviewField({ nodeId, spec, profileSonar, patch }: { nodeId: string; spec: AgentNode; profileSonar?: "issues" | "analyze"; patch: (p: Record<string, unknown>) => void }) {
  const nodes = useEditor((s) => s.nodes);
  const edges = useEditor((s) => s.edges);
  const label = (id: string) => {
    const n = nodes.find((x) => x.id === id)?.data.spec;
    return n?.label?.trim() || id;
  };
  const agentsHere = nodes.filter((n) => n.id !== nodeId && n.data.spec.type === "agent");
  const review = spec.review;
  // Quem entrega para a revisão é o palpite de quem corrige.
  const guess = () => edges.find((e) => e.target === nodeId && agentsHere.some((n) => n.id === e.source))?.source ?? agentsHere[0]?.id;
  const next = edges.filter((e) => e.source === nodeId && e.data?.kind !== "call").map((e) => label(e.target));
  const sonar = spec.sonar ?? profileSonar;
  const rounds = review?.maxRounds ?? REVIEW_DEFAULT_ROUNDS;
  // A volta para quem corrige é da revisão: uma ligação comum para lá faria voltar até quando aprova.
  const setReturn = (to: string, base: { maxRounds: number }) => {
    patch({ review: { ...base, returnTo: to }, outputSchema: undefined });
    useEditor.setState((s) => ({ edges: s.edges.filter((e) => !(e.source === nodeId && e.target === to && e.data?.kind !== "call")) }));
  };

  return (
    <div className="field review-field">
      <label className="check">
        <input
          type="checkbox"
          checked={!!review}
          disabled={!review && agentsHere.length === 0}
          onChange={(e) => {
            const to = guess();
            if (e.target.checked && to) setReturn(to, { maxRounds: REVIEW_DEFAULT_ROUNDS });
            else patch({ review: undefined });
          }}
        />
        <span>
          <strong>{t("Revisa e devolve para correção")}</strong>
          <span className="field-hint">
            {agentsHere.length === 0
              ? t("Coloque antes o agente que faz o trabalho (o dev): é para ele que a revisão devolve.")
              : t("Ele revisa o trabalho de outra etapa. Reprovou: o trabalho volta só com o que corrigir e passa por ele de novo. Aprovou: segue em frente, ou termina com o relatório.")}
          </span>
        </span>
      </label>
      {review && (
        <div className="review-body">
          <Field label={t("Quem corrige")}>
            <select value={review.returnTo} onChange={(e) => setReturn(e.target.value, review)}>
              {!agentsHere.some((n) => n.id === review.returnTo) && <option value={review.returnTo}>{t("(etapa que não existe mais)")}</option>}
              {agentsHere.map((n) => (
                <option key={n.id} value={n.id}>
                  {label(n.id)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t("Voltas para correção, no máximo")} hint={t("Se ainda reprovar depois disso, a execução para e mostra o último relatório.")}>
            <NumberField value={rounds} min={1} onCommit={(n) => n !== undefined && patch({ review: { ...review, maxRounds: Math.min(REVIEW_MAX_ROUNDS, Math.max(1, Math.round(n))) } })} />
          </Field>
          {spec.agentId ? (
            <label className="check">
              <input
                type="checkbox"
                checked={sonar === "analyze"}
                disabled={profileSonar === "analyze"}
                onChange={(e) => patch({ sonar: e.target.checked ? "analyze" : undefined })}
              />
              <span>
                <strong>{t("Rodar o SonarQube antes de revisar")}</strong>
                <span className="field-hint">
                  {profileSonar === "analyze"
                    ? t("O agente já analisa no SonarQube antes de começar.")
                    : t("Analisa o projeto (com o que o dev mudou) e entrega ao revisor o Quality Gate e os problemas apontados.")}
                </span>
              </span>
            </label>
          ) : (
            !sonar && <p className="field-hint">{t("Para ele ver o Quality Gate, ligue o SonarQube desta etapa (mais acima) em “analisar antes”.")}</p>
          )}
          <p className="note review-flow">
            {t("Como fica: {dev} entrega → {rev} revisa → reprovou: volta para {dev} (até {n}×) · aprovou: {after}.", {
              dev: label(review.returnTo),
              rev: spec.label?.trim() || nodeId,
              n: rounds,
              after: next.length ? t("segue para {next}", { next: next.join(", ") }) : t("termina e mostra o relatório"),
            })}
          </p>
        </div>
      )}
    </div>
  );
}

// ── Nó ──────────────────────────────────────────────────────────────────

function NodeInspector({ node }: { node: FlowNode }) {
  const spec = node.data.spec;
  const updateNode = useEditor((s) => s.updateNode);
  const renameNode = useEditor((s) => s.renameNode);
  const setEntry = useEditor((s) => s.setEntry);
  const isEntry = useEditor((s) => s.meta.entry === node.id);
  const chatMode = useChatMode();
  const agents = useAgents((s) => s.agents);
  const graphId = useEditor((s) => s.meta.id);
  const profile = spec.type === "agent" && spec.agentId ? agents.find((a) => a.id === spec.agentId) : undefined;
  const provider = profile?.provider ?? (spec.type === "agent" ? spec.provider : undefined) ?? "claude";

  const patch = (p: Record<string, unknown>) => updateNode(node.id, (s) => ({ ...s, ...p }) as GraphNode);

  return (
    <div className="inspector-body">
      <Field label={t("Nome")} hint={t("Como a etapa aparece no canvas.")}>
        <input value={spec.label ?? ""} onChange={(e) => patch({ label: e.target.value || undefined })} />
      </Field>

      {/* Numa conversa, quem começa é sempre o chat. */}
      {spec.type === "chat" || (spec.type === "trigger" && !isEntry) ? null : isEntry ? (
        <p className="note note-ok">{t("O pipeline começa nesta etapa.")}</p>
      ) : chatMode ? null : (
        <button onClick={() => setEntry(node.id)} title={t("Faz o pipeline começar por esta etapa")}>
          {t("Começar o pipeline por aqui")}
        </button>
      )}

      {spec.type === "chat" && <ChatFields spec={spec} patch={patch} mode={chatMode} />}
      {spec.type === "trigger" && <TriggerFields spec={spec} patch={patch} />}

      {spec.type === "agent" && (
        <>
          <Field label={t("Agente")} hint={t("Chame um agente da área de Agentes (o propósito, a assinatura e o modo vêm dele e acompanham o que você mudar lá), ou monte um só para esta etapa.")}>
            <select
              value={spec.agentId ?? ""}
              onChange={(e) => {
                const a = agents.find((x) => x.id === e.target.value);
                patch(a ? { agentId: a.id, label: a.name, role: a.name, provider: undefined, model: undefined } : { agentId: undefined, role: t("agente"), model: undefined });
              }}
            >
              <option value="">{t("Agente avulso (só desta etapa)")}</option>
              {spec.agentId && !profile && <option value={spec.agentId}>{t("(agente apagado)")}</option>}
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </Field>
          {spec.agentId && !profile && <p className="field-error">{t("Este agente foi apagado: escolha outro, ou a execução não começa.")}</p>}
          {profile && (
            <p className="note">
              {profile.purpose.trim() || t("Sem propósito definido.")}{" "}
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  useAgents.getState().select(profile.id);
                  useAgents.getState().setEditing(true);
                  useUi.getState().setView("agents");
                }}
              >
                {t("Editar agente")}
              </button>
            </p>
          )}
          {!spec.agentId && (
            <Field label={t("Papel")} hint={t("Quem este agente é, em poucas palavras (ex.: dev, revisor).")}>
              <input value={spec.role} onChange={(e) => patch({ role: e.target.value })} />
            </Field>
          )}
          <Field
            label={spec.agentId ? t("O que ele deve fazer nesta etapa") : t("Instruções")}
            hint={spec.agentId ? t("Somado ao propósito do agente e à tarefa da execução.") : t("O que ele deve fazer e como. A tarefa da execução é somada a isto.")}
          >
            <textarea rows={9} value={spec.systemPrompt} onChange={(e) => patch({ systemPrompt: e.target.value })} />
          </Field>
          {!spec.agentId && (
            <Field label={t("Quem roda")} hint={t("O Codex usa a sua assinatura do ChatGPT. Ele não pede permissão no meio do trabalho nem chama outros blocos.")}>
              <select value={spec.provider ?? "claude"} onChange={(e) => patch({ provider: e.target.value === "codex" ? "codex" : undefined, model: undefined, effort: undefined })}>
                <option value="claude">Claude</option>
                <option value="codex">Codex</option>
              </select>
            </Field>
          )}
          <Field label={t("Modelo")}>
            {provider === "codex" ? (
              <input value={spec.model ?? ""} onChange={(e) => patch({ model: e.target.value.trim() || undefined })} placeholder={t("Padrão da assinatura")} spellCheck={false} />
            ) : (
              <ModelSelect value={spec.model ?? ""} onChange={(model) => patch({ model: model || undefined })} emptyLabel={profile ? t("Modelo do agente") : t("Padrão das configurações")} />
            )}
          </Field>
          <Field label={t("Esforço")} hint={t("Quanto o modelo pensa antes de agir. Mais alto acerta mais em tarefas difíceis, mas gasta mais tokens e demora mais.")}>
            <EffortSelect
              value={spec.effort}
              onChange={(effort) => patch({ effort })}
              provider={provider}
              model={spec.model ?? profile?.model}
              emptyLabel={profile?.effort ? t("Esforço do agente") : t("Padrão do modelo")}
            />
          </Field>
          {!spec.agentId && (
          <div className="field">
            <span className="field-label">{t("Como ele trabalha")}</span>
            <div className="segmented" role="radiogroup" aria-label={t("Como ele trabalha")}>
              {(
                [
                  ["manual", Hand, t("Me perguntar")],
                  ["auto", Zap, t("Automático")],
                ] as const
              ).map(([mode, Icon, text]) => (
                <button
                  key={mode}
                  type="button"
                  role="radio"
                  aria-checked={spec.permissionMode === mode}
                  className={spec.permissionMode === mode ? "on" : undefined}
                  onClick={() => patch({ permissionMode: mode })}
                >
                  <Icon size={15} aria-hidden /> {text}
                </button>
              ))}
            </div>
            {OTHER_MODE[spec.permissionMode] ? (
              <span className="field-hint">
                {t(
                  "Este agente está em “{mode}” (de um modelo pronto): o que não estiver marcado abaixo é negado. Escolha um dos dois modos para trocar.",
                  { mode: OTHER_MODE[spec.permissionMode]! },
                )}
              </span>
            ) : (
              <span className="field-hint">{MODE_HINT[spec.permissionMode]}</span>
            )}
          </div>
          )}
          {chatMode && (
            <label className="check">
              <input type="checkbox" checked={spec.memory !== false} onChange={(e) => patch({ memory: e.target.checked ? undefined : false })} />
              <span>
                <strong>{t("Lembra da conversa")}</strong>
                <span className="field-hint">
                  {t(
                    "Continua de onde parou a cada pedido, sabendo o que já fez. Desligado, cada pedido começa do zero (bom para um revisor que deve olhar sempre com olhos novos). Só vale se a memória do chat estiver ligada.",
                  )}
                </span>
              </span>
            </label>
          )}
          {spec.agentId ? (
            profile?.sonar && (
              <p className="note">
                {t("Este agente usa o SonarQube ({how}).", {
                  how: profile.sonar === "analyze" ? t("analisa antes e lê o que ele aponta") : t("lê o que ele aponta"),
                })}
              </p>
            )
          ) : (
            <SonarAgentField value={spec.sonar} onChange={(sonar) => patch({ sonar })} />
          )}
          {!chatMode && (
            <label className="check">
              <input type="checkbox" checked={spec.approval === true} onChange={(e) => patch({ approval: e.target.checked ? true : undefined })} />
              <span>
                <strong>{t("Precisa da minha aprovação")}</strong>
                <span className="field-hint">
                  {spec.approval
                    ? t("Quando ele terminar, o fluxo espera você: aprovar segue; devolver com um pedido faz ele refazer; reprovar para a execução.")
                    : t("Desligado, ele decide sozinho e o fluxo segue assim que ele termina.")}
                </span>
              </span>
            </label>
          )}
          <ReviewField nodeId={node.id} spec={spec} profileSonar={profile?.sonar} patch={patch} />
          {!spec.agentId && spec.permissionMode !== "auto" && (
            <div className="field">
              <span className="field-label">{spec.permissionMode === "manual" ? t("Pode fazer sem perguntar") : t("O que ele pode fazer")}</span>
              <ToolsField key={node.id} value={spec.allowedTools} onChange={(allowedTools) => patch({ allowedTools })} />
            </div>
          )}
          <div className="field">
            <span className="field-label">{t("Ferramentas externas")}</span>
            <span className="field-hint">
              {profile ? t("As do agente já vêm ligadas; marque outras só para esta etapa.") : t("Servidores MCP que ele pode usar nesta etapa. Ligar é liberar: ele usa sem perguntar.")}
            </span>
            <McpPicker key={node.id} value={spec.mcp ?? []} inherited={profile?.mcp} onChange={(mcp) => patch({ mcp: mcp.length ? mcp : undefined })} />
          </div>
          {spec.review ? null : (
          <details className="field advanced-field">
            <summary className="field-label">
              {t("Avançado: perguntas para escolher caminhos")}
              {outputFieldsOf(spec).length > 0 && <span className="muted"> · {t("{n} em uso", { n: outputFieldsOf(spec).length })}</span>}
            </summary>
            <span className="field-hint">
              {t("Para revisar e devolver ao dev, use “Revisa e devolve para correção”, acima: não precisa disto.")}{" "}
              {t(
                "Servem para o pipeline escolher o caminho sozinho. Você escreve a pergunta; a resposta é ele quem dá, a cada execução. Ex.: o revisor responde “O código está bom?” com sim ou não, e nas ligações você diz para onde ir em cada caso (não → volta para o dev corrigir). Se ele só faz um trabalho e segue em frente, deixe vazio.",
              )}
            </span>
            <OutputFieldsField
              key={node.id}
              value={spec.outputSchema}
              onChange={(outputSchema) => patch({ outputSchema })}
              jsonEditor={<JsonObjectField value={spec.outputSchema} onCommit={(outputSchema) => patch({ outputSchema })} />}
            />
          </details>
          )}
          {profile ? (
            <p className="field-hint lesson-hint">
              <GraduationCap size={13} aria-hidden /> {t("As lições de {name} ficam no agente (área Agentes → Editar) e valem em todo pipeline que o chamar.", { name: profile.name })}
            </p>
          ) : (
            !spec.agentId && <LessonsEditor key={node.id} lessonKey={lessonKey(graphId, { id: node.id })} agentName={spec.label?.trim() || spec.role || node.id} compact />
          )}
        </>
      )}

      {spec.type === "check" && <ChecksField spec={spec} patch={patch} />}

      {spec.type === "command" && (
        <>
          <Field label={t("Comando")} hint={t("Roda no terminal, na pasta de trabalho. Ex.: npm test")}>
            <input className="mono" value={spec.command} onChange={(e) => patch({ command: e.target.value })} spellCheck={false} />
          </Field>
          <Field label={t("Tempo limite (ms)")} hint={t("O comando é encerrado se passar disso.")}>
            <NumberField value={spec.timeoutMs} optional step={1000} onCommit={(timeoutMs) => patch({ timeoutMs })} />
          </Field>
          <p className="note">
            {t("Para decidir o próximo passo, use nas ligações de saída os campos")} <code>ok</code>, <code>exitCode</code>, <code>stdout</code>,{" "}
            <code>stderr</code> {t("ou")} <code>timedOut</code>.
          </p>
        </>
      )}

      {spec.type === "gate" && (
        <Field label={t("Pergunta")} hint={t("O pipeline pausa até você aprovar ou reprovar. Nas ligações de saída, use o campo approved.")}>
          <textarea rows={3} value={spec.prompt ?? ""} onChange={(e) => patch({ prompt: e.target.value || undefined })} />
        </Field>
      )}

      {spec.type === "router" && (
        <p className="note">{t("Esta etapa não executa nada: repassa a saída da etapa anterior para as condições das ligações decidirem o caminho.")}</p>
      )}

      {spec.type === "end" && (
        <Field label={t("Resultado")} hint={t("Como a execução termina ao chegar aqui.")}>
          <select value={spec.outcome} onChange={(e) => patch({ outcome: e.target.value })}>
            <option value="success">{t("sucesso")}</option>
            <option value="failure">{t("falha")}</option>
          </select>
        </Field>
      )}

      {spec.type === "fork" && (
        <>
          <p className="note">
            {t("Todas as saídas desta etapa são seguidas")} <strong>{t("ao mesmo tempo")}</strong>. {t("Use ao menos duas e termine os ramos numa etapa")}{" "}
            <strong>{t("Juntar")}</strong>. {t("Se um ramo falhar, os outros continuam.")}
          </p>
          <label className="check">
            <input type="checkbox" checked={spec.isolate} onChange={(e) => patch({ isolate: e.target.checked })} />
            <span>
              <strong>{t("Isolar cada ramo em um worktree git")}</strong>
              <span className="field-hint">
                {t(
                  "Evita que ramos em paralelo se atropelem nos arquivos: cada um trabalha numa cópia e o Juntar mescla de volta. Se dois ramos mexerem na mesma linha, o conflito é reportado em vez de sobrescrever. Só vale em runs isoladas num repositório git; senão os ramos dividem a pasta.",
                )}
              </span>
            </span>
          </label>
        </>
      )}

      {spec.type === "join" && (
        <p className="note">
          {t("Espera todos os ramos paralelos. Entrega")} <code>ok</code>, <code>results</code> {t("(saída de cada ramo, pelo id da etapa que chegou aqui)")},{" "}
          <code>failed</code> {t("e")} <code>conflicts</code>. {t("Use nas ligações de saída, por exemplo")} <code>ok = true</code>.
        </p>
      )}

      <details className="advanced">
        <summary>{t("Avançado")}</summary>
        <div className="advanced-body">
          <IdField id={node.id} onRename={(next) => renameNode(node.id, next)} />
          {spec.type === "agent" && (
            <Field
              label={t("Limite de passos")}
              hint={t(
                "Cada passo é uma coisa que ele faz: ler um arquivo, editar, rodar um comando. Se passar do limite, a etapa para com erro. É um freio para um agente que se perdeu e fica tentando sem parar. Na dúvida, deixe sem limite: o pipeline já tem um teto de gasto.",
              )}
            >
              <TurnsField key={node.id} value={spec.maxTurns} onChange={(maxTurns) => patch({ maxTurns })} />
            </Field>
          )}
        </div>
      </details>
    </div>
  );
}

// ── Chat ────────────────────────────────────────────────────────────────

function ChatFields({
  spec,
  patch,
  mode,
}: {
  spec: Extract<GraphNode, { type: "chat" }>;
  patch: (p: Record<string, unknown>) => void;
  mode: "direct" | "team" | null;
}) {
  const edges = useEditor((s) => s.edges);
  const nodes = useEditor((s) => s.nodes);
  const team = useMemo(
    () => edges.filter((e) => e.source === spec.id).map((e) => nodes.find((n) => n.id === e.target)?.data.spec.label || e.target),
    [edges, nodes, spec.id],
  );
  const usdField = (key: "maxCostPerMessageUsd" | "maxCostUsd", label: string, hint: string) => (
    <Field label={label} hint={hint}>
      <NumberField value={spec[key]} optional min={0.01} step={0.1} placeholder={t("Sem teto")} onCommit={(v) => patch({ [key]: v && v > 0 ? v : undefined })} />
    </Field>
  );
  return (
    <>
      <p className="note">
        {team.length === 0
          ? t("Ligue o chat a quem vai atender os pedidos. Uma ligação comum manda cada pedido direto; ligado a dois ou mais, o chat vira um coordenador e escolhe quem chamar.")
          : mode === "team"
            ? t("Coordenador: para cada pedido, decide quem chamar ({team}). Os pedidos e as respostas aparecem no painel de chat.", { team: team.join(", ") })
            : t("Direto: cada pedido vai para {first} e segue as ligações a partir dele. Ligue o chat a mais blocos para ele escolher quem chamar.", { first: team[0]! })}
      </p>
      <Field
        label={t("Instruções")}
        hint={
          mode === "team"
            ? t("Como o coordenador deve agir. Ex.: confirme comigo antes de mudanças grandes; sempre peça revisão depois de mudar código.")
            : t("Vão junto com cada pedido. Ex.: responda em português; não mexa na pasta docs.")
        }
      >
        <textarea rows={5} value={spec.instructions} onChange={(e) => patch({ instructions: e.target.value })} />
      </Field>
      {mode === "team" && (
        <>
          <Field label={t("Modelo do coordenador")} hint={t("Quem decide quem chamar. Os agentes da equipe usam os modelos deles.")}>
            <ModelSelect value={spec.model ?? ""} onChange={(model) => patch({ model: model || undefined })} emptyLabel={t("Padrão das configurações")} />
          </Field>
          <Field label={t("Esforço do coordenador")}>
            <EffortSelect value={spec.effort} onChange={(effort) => patch({ effort })} provider="claude" model={spec.model} emptyLabel={t("Padrão do modelo")} />
          </Field>
          <label className="check">
            <input type="checkbox" checked={spec.readFiles} onChange={(e) => patch({ readFiles: e.target.checked })} />
            <span>
              <strong>{t("Pode ler os arquivos do projeto")}</strong>
              <span className="field-hint">{t("Para responder perguntas sobre o código sem chamar ninguém. Ele nunca edita: quem edita é a equipe.")}</span>
            </span>
          </label>
        </>
      )}
      <label className="check">
        <input type="checkbox" checked={spec.memory} onChange={(e) => patch({ memory: e.target.checked })} />
        <span>
          <strong>{t("Os agentes lembram da conversa")}</strong>
          <span className="field-hint">{t("Cada pedido continua de onde o anterior parou. Dá para desligar em cada agente.")}</span>
        </span>
      </label>
      <div className="field">
        <span className="field-label">{t("Limites (opcionais)")}</span>
        <span className="field-hint">{t("Vazio = sem teto. O custo de cada mensagem aparece no chat de qualquer forma.")}</span>
      </div>
      {usdField("maxCostPerMessageUsd", t("Custo máximo por pedido (US$)"), t("Ao chegar nele, o pedido para e conta o que deu tempo de fazer."))}
      {usdField("maxCostUsd", t("Custo máximo da conversa (US$)"), t("Somando todos os pedidos. Ao chegar nele, a conversa não aceita mais pedidos."))}
      {mode === "team" && (
        <Field label={t("Chamadas por pedido")} hint={t("Quantas vezes, num pedido, os agentes podem chamar uns aos outros.")}>
          <NumberField value={spec.maxCallsPerMessage} optional placeholder={t("Sem teto")} onCommit={(v) => patch({ maxCallsPerMessage: v && v > 0 ? Math.round(v) : undefined })} />
        </Field>
      )}
    </>
  );
}

// ── Ligação (aresta) ──────────────────────────────────────────────────────────────

function EdgeInspector({ edge }: { edge: FlowEdge }) {
  const edges = useEditor((s) => s.edges);
  const updateEdge = useEditor((s) => s.updateEdge);
  const moveEdge = useEditor((s) => s.moveEdge);
  const condition = edge.data?.condition;
  const { index, total } = edgePriority(edges, edge.id);

  const source = useEditor((s) => s.nodes.find((n) => n.id === edge.source)?.data.spec);
  const target = useEditor((s) => s.nodes.find((n) => n.id === edge.target)?.data.spec);
  const fromFork = source?.type === "fork";
  const call = edge.data?.kind === "call";
  // "Pode chamar": de um agente ou do chat para algo que faz um trabalho.
  const canCall =
    (source?.type === "agent" || source?.type === "chat") &&
    (target?.type === "agent" || target?.type === "command" || target?.type === "check" || target?.type === "gate");
  const kindField = canCall ? (
    <Field
      label={t("Tipo de ligação")}
      hint={
        call
          ? t("\"{source}\" decide se e quando chamar \"{target}\", com um pedido, e recebe a resposta de volta. Não é um caminho do fluxo.", {
              source: source?.label || edge.source,
              target: target?.label || edge.target,
            })
          : t("Caminho do fluxo: depois de \"{source}\", o trabalho segue por aqui (se a condição valer).", { source: source?.label || edge.source })
      }
    >
      <select value={call ? "call" : "flow"} onChange={(e) => updateEdge(edge.id, { kind: e.target.value === "call" ? "call" : null })}>
        <option value="flow">{t("Sempre passa por (caminho do fluxo)")}</option>
        <option value="call">{t("Pode chamar (quem está na origem decide)")}</option>
      </select>
    </Field>
  ) : null;
  const sourceFields = source ? outputFieldsOf(source) : [];

  const setCondition = (c: EdgeCondition | null) => updateEdge(edge.id, { condition: c });
  const type: ConditionValueType = condition ? conditionValueType(condition.equals) : "boolean";
  /** Valor inicial da condição para um campo conhecido: o tipo certo já vem escolhido. */
  const conditionFor = (path: string): EdgeCondition => {
    const ft = sourceFields.find((f) => f.name === path)?.type;
    return { path, equals: ft === "number" ? 0 : ft === "string" ? "" : true };
  };

  // Saída de um fork: é sempre seguida, em paralelo. Não há condição nem prioridade a editar.
  if (fromFork) {
    return (
      <div className="inspector-body">
        <Field label={t("Rótulo")} hint={t("Texto mostrado sobre a seta.")}>
          <input
            value={typeof edge.label === "string" ? edge.label : ""}
            onChange={(e) => updateEdge(edge.id, { label: e.target.value })}
          />
        </Field>
        <p className="note">{t("Esta ligação é seguida ao mesmo tempo que as outras saídas da etapa Paralelo.")}</p>
        {condition && (
          <>
            <p className="field-error">{t("Saídas de uma etapa Paralelo não podem ter condição: ela impediria o pipeline de ser salvo.")}</p>
            <button onClick={() => setCondition(null)}>{t("Remover a condição")}</button>
          </>
        )}
      </div>
    );
  }

  if (call) {
    return (
      <div className="inspector-body">
        {kindField}
        <Field label={t("Rótulo")} hint={t("Texto mostrado sobre a seta.")}>
          <input value={typeof edge.label === "string" ? edge.label : ""} onChange={(e) => updateEdge(edge.id, { label: e.target.value })} />
        </Field>
        <p className="note">
          {t(
            "Quem é chamado recebe o pedido e a tarefa, faz o trabalho e, se tiver ligações comuns saindo dele, o fluxo segue por elas antes de a resposta voltar (ex.: Dev → Verificação). Quem está esperando a resposta nunca é chamado de volta.",
          )}
        </p>
      </div>
    );
  }

  return (
    <div className="inspector-body">
      {kindField}
      <Field label={t("Rótulo")} hint={t("Texto mostrado sobre a seta.")}>
        <input
          value={typeof edge.label === "string" ? edge.label : ""}
          onChange={(e) => updateEdge(edge.id, { label: e.target.value })}
        />
      </Field>

      <Field label={t("Quando seguir esta ligação")}>
        <select
          value={condition ? "when" : "always"}
          onChange={(e) =>
            setCondition(
              e.target.value === "when"
                ? conditionFor((sourceFields.find((f) => f.type === "boolean") ?? sourceFields[0])?.name ?? "approved")
                : null,
            )
          }
        >
          <option value="always">{t("Sempre (ou: senão)")}</option>
          <option value="when">{t("Quando um campo da saída for…")}</option>
        </select>
      </Field>

      {condition && (
        <div className="condition">
          <Field
            label={t("Campo da saída")}
            hint={
              sourceFields.length
                ? t("Campos de \"{source}\": {fields}.", {
                    source: source?.label || edge.source,
                    fields: sourceFields
                      .map((f) => (f.type === "other" ? f.name : `${f.name} (${FIELD_TYPE_LABEL[f.type].toLowerCase()})`))
                      .join(", "),
                  })
                : source?.type === "agent"
                  ? t("\"{source}\" não tem perguntas para responder: adicione em \"Avançado: perguntas para escolher caminhos\", no painel dele.", {
                      source: source.label || edge.source,
                    })
                  : t("Caminho com pontos, ex.: approved, ok, resultado.status")
            }
          >
            <input
              className="mono"
              value={condition.path}
              spellCheck={false}
              list={`fields-${edge.id}`}
              onChange={(e) => {
                const path = e.target.value;
                const known = sourceFields.find((f) => f.name === path);
                // Escolheu um campo conhecido de outro tipo: já ajusta o valor comparado.
                if (known && known.type !== "other" && known.type !== "list" && conditionValueType(condition.equals) !== known.type) {
                  setCondition(conditionFor(path));
                } else setCondition({ ...condition, path });
              }}
            />
            <datalist id={`fields-${edge.id}`}>
              {sourceFields.map((f) => (
                <option key={f.name} value={f.name} />
              ))}
            </datalist>
          </Field>
          <div className="row">
            <Field label={t("Tipo")}>
              <select
                value={type}
                onChange={(e) => {
                  const vt = e.target.value as ConditionValueType;
                  setCondition({ ...condition, equals: vt === "boolean" ? true : vt === "number" ? 0 : vt === "null" ? null : "" });
                }}
              >
                <option value="boolean">{t("sim / não")}</option>
                <option value="string">{t("texto")}</option>
                <option value="number">{t("número")}</option>
                <option value="null">{t("nulo")}</option>
              </select>
            </Field>
            <Field label={t("Igual a")}>
              {type === "boolean" ? (
                <select
                  value={String(condition.equals)}
                  onChange={(e) => setCondition({ ...condition, equals: e.target.value === "true" })}
                >
                  <option value="true">{t("sim (true)")}</option>
                  <option value="false">{t("não (false)")}</option>
                </select>
              ) : type === "null" ? (
                <input value="null" disabled />
              ) : (
                <input
                  value={String(condition.equals)}
                  type={type === "number" ? "number" : "text"}
                  onChange={(e) => setCondition({ ...condition, equals: parseConditionValue(type, e.target.value) })}
                />
              )}
            </Field>
          </div>
        </div>
      )}

      <div className="priority">
        <span className="field-label">{t("Prioridade")}</span>
        <p className="note">
          {total > 1
            ? t("#{index} de {total} saídas de \"{source}\". A primeira cuja condição vale é a escolhida.", { index, total, source: edge.source })
            : t("Única saída de \"{source}\".", { source: edge.source })}
        </p>
        {total > 1 && (
          <div className="row">
            <button disabled={index <= 1} onClick={() => moveEdge(edge.id, -1)}>
              ↑ {t("Subir")}
            </button>
            <button disabled={index >= total} onClick={() => moveEdge(edge.id, 1)}>
              ↓ {t("Descer")}
            </button>
          </div>
        )}
        {!condition && index < total && (
          <p className="field-error">
            {t("Esta ligação sempre vale, então as {n} seguinte(s) nunca serão avaliadas. Desça-a para o fim.", { n: total - index })}
          </p>
        )}
        <p className="muted">{t("Condição atual: {condition}", { condition: describeCondition(condition) })}</p>
      </div>
    </div>
  );
}

// ── Grafo ───────────────────────────────────────────────────────────────

/** De que projeto é o pipeline: define a pasta da conversa e em que projeto ele aparece. */
function PipelineProjectField() {
  const filePath = useEditor((s) => s.filePath);
  const items = useLibrary((s) => s.items);
  const assign = useLibrary((s) => s.assign);
  const projects = useProjects((s) => s.list);
  const [busy, setBusy] = useState(false);
  if (projects.length === 0) return null;
  const entry = filePath ? items.find((i) => i.path.toLowerCase() === filePath.toLowerCase()) : undefined;
  const value = entry?.projectId ?? "";
  const project = projects.find((p) => p.id === value);
  return (
    <Field
      label={t("Projeto")}
      hint={
        !filePath
          ? t("Salve o pipeline primeiro: ele entra no projeto escolhido no alto da barra lateral, e depois dá para trocar aqui.")
          : project
            ? t("A conversa deste pipeline trabalha em {repo}.", { repo: project.repo })
            : t("Sem projeto: a conversa pergunta a pasta.")
      }
    >
      <select
        value={value}
        disabled={!filePath || busy}
        onChange={async (e) => {
          if (!filePath) return;
          const id = e.target.value || null;
          setBusy(true);
          try {
            await assign(filePath, id);
            // Continua à vista em "Meus pipelines": a barra lateral passa para o projeto escolhido.
            const current = useProjects.getState().currentId;
            if (current && current !== id) useProjects.getState().select(id);
          } catch (err) {
            useUi.getState().notify({ kind: "error", text: t("Não deu para trocar o projeto: {error}", { error: err instanceof Error ? err.message : String(err) }) });
          } finally {
            setBusy(false);
          }
        }}
      >
        <option value="">{t("Nenhum")}</option>
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </Field>
  );
}

function GraphInspector() {
  const meta = useEditor((s) => s.meta);
  const nodes = useEditor((s) => s.nodes);
  const updateMeta = useEditor((s) => s.updateMeta);

  return (
    <div className="inspector-body">
      <Field label={t("Nome")}>
        <input value={meta.name} onChange={(e) => updateMeta({ name: e.target.value })} />
      </Field>
      <Field label={t("Descrição")} hint={t("Para lembrar do que o pipeline faz.")}>
        <textarea rows={3} value={meta.description ?? ""} onChange={(e) => updateMeta({ description: e.target.value })} />
      </Field>
      <PipelineProjectField />
      <Field label={t("Começa em")} hint={t("A primeira etapa a rodar.")}>
        <select value={meta.entry} onChange={(e) => updateMeta({ entry: e.target.value })}>
          {!nodes.some((n) => n.id === meta.entry) && <option value={meta.entry}>{t("(inexistente)")}</option>}
          {nodes.map((n) => (
            <option key={n.id} value={n.id}>
              {n.data.spec.label || n.id}
            </option>
          ))}
        </select>
      </Field>

      <div className="section">
        <h3>{t("Limites de segurança")}</h3>
        <Field label={t("Máx. de visitas por etapa")} hint={t("Corta voltas que não terminam (ex.: dev ⇄ revisor).")}>
          <NumberField
            value={meta.limits.maxVisitsPerNode}
            onCommit={(n) => n !== undefined && updateMeta({ limits: { maxVisitsPerNode: n } })}
          />
        </Field>
        <Field label={t("Orçamento máximo (US$)")} hint={t("Vazio = sem limite. A execução para ao atingir o valor.")}>
          <NumberField
            value={meta.limits.maxBudgetUsd}
            optional
            min={0}
            step={0.5}
            onCommit={(n) => updateMeta({ limits: { maxBudgetUsd: n && n > 0 ? n : undefined } })}
          />
        </Field>
      </div>

      <details className="advanced">
        <summary>{t("Avançado")}</summary>
        <div className="advanced-body">
          <Field label={t("Identificador")} hint={t("Identifica o pipeline no histórico de execuções.")}>
            <input value={meta.id} onChange={(e) => updateMeta({ id: e.target.value })} spellCheck={false} />
          </Field>
        </div>
      </details>
    </div>
  );
}

function PanelHead({ icon, title, subtitle, onClose }: { icon: ReactNode; title: string; subtitle: string; onClose: () => void }) {
  return (
    <header className="panel-head">
      {icon}
      <div className="panel-title">
        <h2>{title}</h2>
        <p>{subtitle}</p>
      </div>
      <button className="icon-btn" onClick={onClose} aria-label={t("Fechar painel")} title={t("Fechar (Esc)")}>
        <X size={16} />
      </button>
    </header>
  );
}

/** Etapa selecionada: edição e, se ela já executou na run mostrada, a aba com o que aconteceu. */
function NodeTabs({ node }: { node: FlowNode }) {
  const visits = useNodeVisits(node.id);
  const [tab, setTab] = useState<"edit" | "run">("edit");
  const active = visits.length > 0 ? tab : "edit";
  return (
    <>
      {visits.length > 0 && (
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={active === "edit"} className={active === "edit" ? "tab on" : "tab"} onClick={() => setTab("edit")}>
            {t("Editar")}
          </button>
          <button role="tab" aria-selected={active === "run"} className={active === "run" ? "tab on" : "tab"} onClick={() => setTab("run")}>
            {t("Execução")} <span className="badge">{visits.length}</span>
          </button>
        </div>
      )}
      {active === "edit" ? <NodeInspector node={node} /> : <NodeRunDetails nodeId={node.id} />}
    </>
  );
}

/** Painel flutuante à direita: aparece ao selecionar uma etapa ou ligação, ou ao abrir os ajustes do pipeline. */
export function Inspector() {
  const editing = useUi((s) => s.editing);
  const setEditing = useUi((s) => s.setEditing);
  const selNode = useEditor((s) => (editing?.kind === "node" ? s.nodes.find((n) => n.id === editing.id) : undefined));
  const selEdge = useEditor((s) => (editing?.kind === "edge" ? s.edges.find((e) => e.id === editing.id) : undefined));
  const sourceLabel = useEditor((s) => (selEdge ? s.nodes.find((n) => n.id === selEdge.source)?.data.spec.label || selEdge.source : ""));
  const targetLabel = useEditor((s) => (selEdge ? s.nodes.find((n) => n.id === selEdge.target)?.data.spec.label || selEdge.target : ""));
  const pipelineOpen = useUi((s) => s.pipelinePanelOpen);
  const setPipelinePanel = useUi((s) => s.setPipelinePanel);
  const forkEdge = useEditor((s) => !!selEdge && s.nodes.find((n) => n.id === selEdge.source)?.data.spec.type === "fork");

  const visible = !!(selNode || selEdge || pipelineOpen);

  const close = useCallback(() => {
    setEditing(null);
    setPipelinePanel(false);
  }, [setEditing, setPipelinePanel]);

  // Esc fecha, a não ser que o foco esteja num campo (lá o Esc é do campo) ou outro modal esteja por cima.
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key !== "Escape" || el.closest("input, textarea, select") || document.querySelector(".modal-backdrop:not(.editor-backdrop)")) return;
      close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visible, close]);

  if (!visible) return null;

  return (
    <div className="modal-backdrop editor-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
    <aside className="inspector is-modal" role="dialog" aria-modal="true" aria-label={t("Editar")}>
      {selNode ? (
        <>
          <PanelHead
            icon={<NodeIcon type={selNode.data.spec.type} />}
            title={NODE_TYPE_LABEL[selNode.data.spec.type]}
            subtitle={NODE_TYPE_HINT[selNode.data.spec.type]}
            onClose={close}
          />
          <NodeTabs key={selNode.id} node={selNode} />
        </>
      ) : selEdge ? (
        <>
          <PanelHead
            icon={
              <span className="type-icon type-edge" aria-hidden>
                <Spline size={16} />
              </span>
            }
            title={forkEdge ? t("Ramo paralelo") : t("Ligação")}
            subtitle={`${sourceLabel} → ${targetLabel}`}
            onClose={close}
          />
          <EdgeInspector key={selEdge.id} edge={selEdge} />
        </>
      ) : (
        <>
          <PanelHead
            icon={
              <span className="type-icon type-pipeline" aria-hidden>
                <SlidersHorizontal size={16} />
              </span>
            }
            title={t("Ajustes do pipeline")}
            subtitle={t("Nome, por onde começa e limites de segurança.")}
            onClose={close}
          />
          <GraphInspector />
        </>
      )}
      <div className="inspector-foot">
        <span className="muted">{t("As mudanças valem na hora.")}</span>
        <button className="primary" onClick={close}>
          {t("Pronto")}
        </button>
      </div>
    </aside>
    </div>
  );
}
