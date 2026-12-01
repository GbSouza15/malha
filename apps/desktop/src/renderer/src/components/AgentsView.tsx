import { AGENT_NODE_ID, agentGraphId, agentGraphInput, type AgentMode, type AgentProfile, type AgentProvider } from "@malha/conversation";
import { Dices, Eye, Hand, Pencil, Plus, Trash2, Zap, type LucideIcon, GraduationCap, PackageOpen } from "lucide-react";
import { currentProject, useCurrentProject, useProjectById, useProjects } from "../state/projects";
import { useEffect, useMemo, useState } from "react";
import type { AgentInput } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { COSMOS, COSMOS_KEYS, COSMOS_KINDS, cosmosOf, type CosmosKey } from "../lib/cosmos";
import { validateGraph } from "../lib/flow";
import { t } from "../lib/i18n";
import { planName } from "../lib/usageView";
import { useAgents } from "../state/agents";
import { useChat } from "../state/chat";
import { useUsage } from "../state/usage";
import { ChatBody, ChatLabels } from "./ChatPanel";
import { AgentAvatar } from "./cosmos/AgentAvatar";
import { LessonsEditor, useLessonCount } from "./LessonsEditor";
import { McpPicker } from "./McpView";
import { exportPackage } from "./PackageDialog";
import { SonarAgentField } from "./SonarSetup";
import { EffortSelect, effortLabel } from "./EffortSelect";
import { ModelSelect } from "./ModelSelect";

const pick = <T,>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)]!;

const SUGGESTIONS: Array<Pick<AgentInput, "name" | "purpose" | "icon" | "color" | "mode" | "web">> = [
  {
    name: t("Pesquisa na internet"),
    icon: "caranguejo",
    color: COSMOS.caranguejo.color,
    mode: "readonly",
    web: true,
    purpose: t(
      "Pesquisa na internet o que eu pedir: faz várias buscas, lê as páginas mais confiáveis e responde em português com os dados organizados (tabela quando ajudar), uma análise curta e a lista de fontes com link. Diz quando as fontes discordam ou quando não achou algo.",
    ),
  },
  { name: t("Dev"), icon: "terra", color: COSMOS.terra.color, mode: "ask", purpose: t("Implementa o que eu pedir no projeto: lê o código antes de mexer, faz só o que foi pedido e conta em poucas linhas o que mudou.") },
  { name: t("Revisor de código"), icon: "saturno", color: COSMOS.saturno.color, mode: "readonly", purpose: t("Revisa o código que eu indicar sem alterar nada: aponta bugs, riscos e o que falta, com arquivo e linha, do mais grave ao menos grave.") },
  { name: t("Testes"), icon: "marte", color: COSMOS.marte.color, mode: "ask", purpose: t("Escreve e roda testes para o código que eu indicar, cobrindo os casos de erro, e explica o que encontrou.") },
  { name: t("Documentador"), icon: "lua", color: COSMOS.lua.color, mode: "ask", purpose: t("Escreve e atualiza a documentação do projeto (README, comentários, guias) a partir do que o código faz de verdade.") },
  { name: t("Explicador do projeto"), icon: "orion", color: COSMOS.orion.color, mode: "readonly", purpose: t("Lê o projeto para responder perguntas: onde algo fica, como funciona, o que quebra se mudar. Cita arquivo e linha.") },
];

/** O objeto do universo e a cor que vem com ele. */
const avatar = (key: CosmosKey) => ({ icon: key, color: COSMOS[key].color });

/** Todo agente novo já nasce com um objeto do universo sorteado. */
const blank = (): AgentInput => {
  const project = currentProject();
  return { name: "", purpose: "", provider: "claude", model: null, mode: "ask", web: true, ...avatar(pick(COSMOS_KEYS)), cwd: project?.repo ?? "", isolate: false, ...(project ? { projectId: project.id } : {}) };
};

const MODES: Record<AgentProvider, Array<{ mode: AgentMode; label: string; icon: LucideIcon; hint: string }>> = {
  claude: [
    { mode: "ask", label: t("Me perguntar"), icon: Hand, hint: t("Lê sozinho; para mudar arquivos ou rodar comandos, pergunta dentro da conversa.") },
    { mode: "auto", label: t("Automático"), icon: Zap, hint: t("Faz tudo sem perguntar. Use com um projeto em git ou isolado.") },
    { mode: "readonly", label: t("Só ler"), icon: Eye, hint: t("Lê o projeto e responde; não muda nada.") },
  ],
  codex: [
    { mode: "auto", label: t("Pode editar"), icon: Zap, hint: t("Trabalha sozinho dentro da pasta (o Codex não tem como perguntar no meio do trabalho).") },
    { mode: "readonly", label: t("Só ler"), icon: Eye, hint: t("Lê o projeto e responde; o sandbox do Codex impede qualquer mudança.") },
  ],
};

/** De que projeto é o agente: geral (serve a todos) ou de um projeto (aparece só nele, na pasta dele). */
function ProjectField({ value, onChange }: { value?: string; onChange(id: string | undefined, repo?: string): void }) {
  const projects = useProjects((s) => s.list);
  if (projects.length === 0) return null;
  return (
    <label className="field">
      <span className="field-label">{t("Projeto")}</span>
      <select
        value={value ?? ""}
        onChange={(e) => {
          const p = projects.find((x) => x.id === e.target.value);
          onChange(p?.id, p?.repo);
        }}
      >
        <option value="">{t("Geral (serve a todos os projetos)")}</option>
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <span className="field-hint">{t("Um agente de projeto recebe a memória do projeto e aparece só nele.")}</span>
    </label>
  );
}

function AgentForm({ agent }: { agent: AgentProfile | null }) {
  const save = useAgents((s) => s.save);
  const remove = useAgents((s) => s.remove);
  const setEditing = useAgents((s) => s.setEditing);
  const plans = useUsage((s) => s.plans);
  const [form, setForm] = useState<AgentInput>(() => (agent ? { ...agent } : blank()));
  const [busy, setBusy] = useState(false);
  const patch = (p: Partial<AgentInput>) => setForm((f) => ({ ...f, ...p }));
  useEffect(() => setForm(agent ? { ...agent } : blank()), [agent]);
  // Agente de projeto: a pasta é a do projeto (não se configura duas vezes).
  const formProject = useProjectById(form.projectId);

  const plan = plans?.[form.provider];
  const modes = MODES[form.provider];
  const setProvider = (provider: AgentProvider) =>
    patch({ provider, model: null, effort: undefined, mode: modes.some((m) => m.mode === form.mode) && MODES[provider].some((m) => m.mode === form.mode) ? form.mode : (MODES[provider][0]?.mode ?? "readonly") });
  const blocked = plan !== undefined && (!plan.available || !plan.signedIn);

  const submit = async () => {
    setBusy(true);
    await save(formProject ? { ...form, cwd: formProject.repo } : form);
    setBusy(false);
  };

  return (
    <div className="agent-form-wrap">
      <div className="agent-form">
        <div className="agent-form-preview">
          <AgentAvatar icon={form.icon} size={112} />
          <span className="agent-cosmos-name">
            <strong>{t(COSMOS[cosmosOf(form.icon)].name)}</strong>
            <span>{t(COSMOS[cosmosOf(form.icon)].about)}</span>
          </span>
        </div>
        <div className="agent-cosmos" role="radiogroup" aria-label={t("Avatar do agente")}>
          {COSMOS_KINDS.map((kind) => (
            <div key={kind} className="agent-cosmos-group">
              <span className="agent-cosmos-kind">{t(kind)}</span>
              <div className="agent-cosmos-list">
                {COSMOS_KEYS.filter((k) => COSMOS[k].kind === kind).map((k) => (
                  <button key={k} type="button" role="radio" aria-checked={cosmosOf(form.icon) === k} aria-label={t(COSMOS[k].name)} title={`${t(COSMOS[k].name)}: ${t(COSMOS[k].about)}`} className={`agent-icon-btn${cosmosOf(form.icon) === k ? " on" : ""}`} onClick={() => patch(avatar(k))}>
                    <AgentAvatar icon={k} size={34} still />
                  </button>
                ))}
              </div>
            </div>
          ))}
          <button type="button" className="agent-cosmos-dice" title={t("Sortear")} onClick={() => patch(avatar(pick(COSMOS_KEYS)))}>
            <Dices size={15} aria-hidden /> {t("Sortear")}
          </button>
        </div>

        <label className="field">
          <span className="field-label">{t("Nome")}</span>
          <input value={form.name} onChange={(e) => patch({ name: e.target.value })} placeholder={t("Novo agente")} autoFocus={!agent} />
        </label>
        <ProjectField value={form.projectId} onChange={(projectId, repo) => patch({ projectId, ...(repo ? { cwd: repo } : {}) })} />
        <label className="field">
          <span className="field-label">{t("Em que este agente deve ajudar?")}</span>
          <textarea rows={4} value={form.purpose} onChange={(e) => patch({ purpose: e.target.value })} placeholder={t("Revisar meu código, escrever testes, explicar como o projeto funciona…")} />
        </label>

        <div className="field">
          <span className="field-label">{t("Qual assinatura ele usa")}</span>
          <div className="segmented" role="radiogroup" aria-label={t("Assinatura")}>
            {(["claude", "codex"] as const).map((p) => (
              <button key={p} type="button" role="radio" aria-checked={form.provider === p} className={form.provider === p ? "on" : undefined} onClick={() => setProvider(p)}>
                {p === "claude" ? "Claude" : "Codex"}
              </button>
            ))}
          </div>
          <span className={blocked ? "field-error" : "field-hint"}>
            {!plan
              ? t("Consultando a assinatura…")
              : blocked
                ? (plan.problem ?? t("Indisponível."))
                : `${t("Plano {name}", { name: planName(plan.plan) || t("sem nome") })}${plan.version ? ` · ${t("versão {version}", { version: plan.version })}` : ""}. ${t("Conta nos limites da sua assinatura.")}`}
          </span>
        </div>

        <div className="field">
          <span className="field-label">{t("Modelo")}</span>
          {form.provider === "claude" ? (
            <ModelSelect value={form.model ?? ""} onChange={(model) => patch({ model: model || null })} emptyLabel={t("Padrão da assinatura")} />
          ) : (
            <select value={form.model ?? ""} onChange={(e) => patch({ model: e.target.value || null })}>
              <option value="">{t("Padrão da assinatura")}{plan?.models.find((m) => m.isDefault) ? ` (${plan.models.find((m) => m.isDefault)!.name})` : ""}</option>
              {plan?.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                  {m.description ? ` — ${m.description}` : ""}
                </option>
              ))}
              {form.model && !plan?.models.some((m) => m.id === form.model) && <option value={form.model}>{form.model}</option>}
            </select>
          )}
        </div>

        <div className="field">
          <span className="field-label">{t("Esforço")}</span>
          <EffortSelect value={form.effort} onChange={(effort) => patch({ effort })} provider={form.provider} model={form.model} emptyLabel={t("Padrão do modelo")} />
          <span className="field-hint">{t("Quanto o modelo pensa antes de agir. Mais alto acerta mais em tarefas difíceis, mas gasta mais tokens e demora mais.")}</span>
        </div>

        <div className="field">
          <span className="field-label">{t("Como ele trabalha")}</span>
          <div className="segmented" role="radiogroup" aria-label={t("Como ele trabalha")} style={{ gridTemplateColumns: `repeat(${modes.length}, 1fr)` }}>
            {modes.map(({ mode, label, icon: Icon }) => (
              <button key={mode} type="button" role="radio" aria-checked={form.mode === mode} className={form.mode === mode ? "on" : undefined} onClick={() => patch({ mode })}>
                <Icon size={15} aria-hidden /> {label}
              </button>
            ))}
          </div>
          <span className="field-hint">{modes.find((m) => m.mode === form.mode)?.hint}</span>
        </div>

        {form.provider === "claude" && (
          <label className="check">
            <input type="checkbox" checked={form.mode === "auto" || form.web === true} disabled={form.mode === "auto"} onChange={(e) => patch({ web: e.target.checked })} />
            <span>
              <strong>{t("Pode pesquisar na internet")}</strong>
              <span className="field-hint">
                {form.mode === "auto" ? t("No modo automático ele já pode.") : t("Faz buscas e lê páginas sozinho, sem perguntar. Não muda nada no computador.")}
              </span>
            </span>
          </label>
        )}

        <SonarAgentField value={form.sonar} onChange={(sonar) => patch({ sonar })} />

        <div className="field">
          <span className="field-label">{t("Ferramentas externas")}</span>
          <span className="field-hint">{t("Servidores MCP que ele pode usar, em qualquer pipeline ou conversa. Ligar é liberar: ele usa sem perguntar.")}</span>
          <McpPicker value={form.mcp ?? []} onChange={(mcp) => patch({ mcp })} />
        </div>

        {formProject ? (
          <div className="field">
            <span className="field-label">{t("Pasta onde ele trabalha")}</span>
            <span className="chat-folder" title={formProject.repo}>
              <code>{formProject.repo}</code>
            </span>
            <span className="field-hint">{t("A do projeto {name}: muda junto se você mudar a pasta do projeto. Nos pipelines, ele trabalha onde o pipeline roda.", { name: formProject.name })}</span>
          </div>
        ) : (
        <label className="field">
          <span className="field-label">{t("Pasta da conversa direta")}</span>
          <div className="row">
            <input value={form.cwd} onChange={(e) => patch({ cwd: e.target.value })} placeholder={t("Vazio: uma pasta própria em Documentos\\Malha\\agentes")} spellCheck={false} />
            <button
              type="button"
              onClick={async () => {
                const dir = await bridge.pickDirectory();
                if (dir) patch({ cwd: dir });
              }}
            >
              {t("Escolher…")}
            </button>
          </div>
          <span className="field-hint">{t("Só vale quando você conversa com ele aqui, na área Agentes. Quando ele trabalha num projeto (na Conversa ou num pipeline), ele usa a pasta do projeto.")}</span>
        </label>
        )}
        <label className="check">
          <input type="checkbox" checked={form.isolate} onChange={(e) => patch({ isolate: e.target.checked })} />
          <span>
            <strong>{t("Isolar cada conversa em um worktree git")}</strong>
            <span className="field-hint">{t("O trabalho fica numa branch separada e você integra ou descarta no fim. A pasta precisa ser um repositório git.")}</span>
          </span>
        </label>

        <div className="agent-form-actions">
          {agent && (
            <button
              className="danger"
              disabled={busy}
              onClick={() => {
                if (window.confirm(t("Apagar o agente \"{name}\" e as conversas dele?\n\nOs arquivos na pasta dele não são apagados.", { name: agent.name }))) void remove(agent.id);
              }}
            >
              <Trash2 size={14} aria-hidden /> {t("Apagar")}
            </button>
          )}
          {agent && (
            <button disabled={busy} onClick={() => void exportPackage({ kind: "agent", agentId: agent.id })} title={t("Um arquivo .malha com este agente, as lições e as ferramentas dele (sem chaves)")}>
              <PackageOpen size={14} aria-hidden /> {t("Exportar")}
            </button>
          )}
          <span className="spacer" />
          {agent && (
            <button disabled={busy} onClick={() => setEditing(false)}>
              {t("Cancelar")}
            </button>
          )}
          <button className="primary" disabled={busy || !form.name.trim() || blocked} onClick={() => void submit()}>
            {agent ? t("Salvar") : t("Criar agente")}
          </button>
        </div>
      </div>

      {agent && (
        <div className="agent-form agent-lessons">
          <LessonsEditor lessonKey={agent.id} agentName={agent.name} />
        </div>
      )}

      {!agent && (
        <section className="agent-suggestions" aria-label={t("Sugestões")}>
          <span className="section-label">{t("Sugestões")}</span>
          <div className="agent-suggestion-list">
            {SUGGESTIONS.map((s) => (
              <button key={s.name} className="agent-suggestion" onClick={() => patch({ ...s, provider: form.provider, mode: MODES[form.provider].some((m) => m.mode === s.mode) ? s.mode : "auto" })}>
                <AgentAvatar icon={s.icon} size={44} />
                <span>
                  <strong>{s.name}</strong>
                  <span className="muted">{s.purpose}</span>
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function AgentChat({ agent }: { agent: AgentProfile }) {
  const lessonCount = useLessonCount(agent.id);
  const setEditing = useAgents((s) => s.setEditing);
  const busy = useChat((s) => s.busy);
  const validation = useMemo(() => validateGraph(agentGraphInput(agent)), [agent]);
  const labels = useMemo(() => ({ chat: agent.name, [AGENT_NODE_ID]: agent.name }), [agent.name]);

  // Agente de projeto conversa na pasta do projeto (a de agora, mesmo que o projeto tenha mudado de pasta).
  const project = useProjectById(agent.projectId);
  const cwd = project?.repo ?? agent.cwd;
  useEffect(() => {
    void useChat.getState().open(agentGraphId(agent.id), { source: () => validation, autoStart: { cwd, isolate: agent.isolate } });
  }, [agent.id, cwd, agent.isolate, validation]);

  return (
    <ChatLabels.Provider value={labels}>
      <div className="agent-chat">
        <header className="agent-chat-head">
          <AgentAvatar icon={agent.icon} size={42} working={busy} />
          <div className="agent-chat-title">
            <strong>{agent.name}</strong>
            <span className="muted">
              {agent.provider === "claude" ? "Claude" : "Codex"}
              {agent.model ? ` · ${agent.model}` : ""}
              {agent.effort ? ` · ${t("esforço {level}", { level: effortLabel(agent.effort).toLowerCase() })}` : ""} · {MODES[agent.provider].find((m) => m.mode === agent.mode)?.label ?? agent.mode}
            </span>
          </div>
          <span className="spacer" />
          {lessonCount > 0 && (
            <button className="lesson-chip" onClick={() => setEditing(true)} title={t("O que ele já aprendeu com as suas correções")}>
              <GraduationCap size={14} aria-hidden /> {lessonCount === 1 ? t("1 lição") : t("{n} lições", { n: lessonCount })}
            </button>
          )}
          <button onClick={() => setEditing(true)}>
            <Pencil size={14} aria-hidden /> {t("Editar")}
          </button>
        </header>
        <div className="agent-chat-body">
          <ChatBody hint={t("Peça o que precisa. {name} lembra do que foi feito nesta conversa.", { name: agent.name })} />
        </div>
      </div>
    </ChatLabels.Provider>
  );
}

/** Área de Agentes: a lista à esquerda e, à direita, a conversa ou o formulário. */
export function AgentsView() {
  const agents = useAgents((s) => s.agents);
  const loaded = useAgents((s) => s.loaded);
  const selectedId = useAgents((s) => s.selectedId);
  const editing = useAgents((s) => s.editing);
  const select = useAgents((s) => s.select);
  const [query, setQuery] = useState("");

  useEffect(() => {
    void useAgents.getState().load();
    void useUsage.getState().loadPlans();
  }, []);

  const selected = agents.find((a) => a.id === selectedId) ?? null;
  const project = useCurrentProject();
  const shown = agents.filter((a) => a.name.toLowerCase().includes(query.trim().toLowerCase()) && (!project || !a.projectId || a.projectId === project.id));

  return (
    <main className="agents" aria-label={t("Agentes")}>
      <aside className="agents-list">
        <div className="agents-list-head">
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("Buscar")} aria-label={t("Buscar agente")} />
          <button className="icon-btn" onClick={() => select(null)} title={t("Criar um agente")} aria-label={t("Criar um agente")}>
            <Plus size={16} />
          </button>
        </div>
        {loaded && agents.length === 0 && <p className="muted agents-empty">{t("Crie o seu primeiro agente ao lado.")}</p>}
        {shown.map((a) => (
          <button key={a.id} className={`agent-item${a.id === selectedId ? " on" : ""}`} onClick={() => select(a.id)} title={a.purpose || a.name}>
            <AgentAvatar icon={a.icon} size={42} />
            <span className="agent-item-text">
              <strong>{a.name}</strong>
              <span className="muted">{a.provider === "claude" ? "Claude" : "Codex"}</span>
            </span>
          </button>
        ))}
      </aside>
      <section className="agents-main">{selected && !editing ? <AgentChat agent={selected} /> : <AgentForm agent={editing ? selected : null} />}</section>
    </main>
  );
}
