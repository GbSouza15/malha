import { type AgentMode, type AgentProfile, type AgentProvider } from "@malha/conversation";
import { BookOpen, Eye, Hand, Plug, Plus, Search, Trash2, Zap, type LucideIcon } from "lucide-react";
import { currentProject, useCurrentProject, useProjectById, useProjects } from "../state/projects";
import { useEffect, useState } from "react";
import type { AgentInput } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { HUES, hueColor, initials, makeIcon, nextHue, readIcon, type HueId } from "../lib/monogram";
import { t } from "../lib/i18n";
import { planName } from "../lib/usageView";
import { useAgents } from "../state/agents";
import { useSettings } from "../state/settings";
import { useUsage } from "../state/usage";
import { AgentAvatar } from "./AgentAvatar";
import { LessonsEditor } from "./LessonsEditor";
import { McpPicker, McpView } from "./McpView";
import { SkillsView } from "./SkillsView";
import { SonarAgentField } from "./SonarSetup";
import { EffortSelect } from "./EffortSelect";
import { ModelSelect } from "./ModelSelect";

const SUGGESTIONS: Array<Pick<AgentInput, "name" | "purpose" | "icon" | "color" | "mode" | "web">> = [
  {
    name: t("Pesquisa na internet"),
    icon: "azul",
    color: hueColor("azul"),
    mode: "readonly",
    web: true,
    purpose: t(
      "Pesquisa na internet o que eu pedir: faz várias buscas, lê as páginas mais confiáveis e responde em português com os dados organizados (tabela quando ajudar), uma análise curta e a lista de fontes com link. Diz quando as fontes discordam ou quando não achou algo.",
    ),
  },
  { name: t("Dev"), icon: "ambar", color: hueColor("ambar"), mode: "ask", purpose: t("Implementa o que eu pedir no projeto: lê o código antes de mexer, faz só o que foi pedido e conta em poucas linhas o que mudou.") },
  { name: t("Revisor de código"), icon: "violeta", color: hueColor("violeta"), mode: "readonly", purpose: t("Revisa o código que eu indicar sem alterar nada: aponta bugs, riscos e o que falta, com arquivo e linha, do mais grave ao menos grave.") },
  { name: t("Testes"), icon: "coral", color: hueColor("coral"), mode: "ask", purpose: t("Escreve e roda testes para o código que eu indicar, cobrindo os casos de erro, e explica o que encontrou.") },
  { name: t("Documentador"), icon: "areia", color: hueColor("areia"), mode: "ask", purpose: t("Escreve e atualiza a documentação do projeto (README, comentários, guias) a partir do que o código faz de verdade.") },
  { name: t("Explicador do projeto"), icon: "verde", color: hueColor("verde"), mode: "readonly", purpose: t("Lê o projeto para responder perguntas: onde algo fica, como funciona, o que quebra se mudar. Cita arquivo e linha.") },
];

/** O campo `icon` (cor e letras) e a cor que vem com ele. */
const look = (hue: HueId, letters?: string | null) => ({ icon: makeIcon(hue, letters), color: hueColor(hue) });

/** Todo agente novo já nasce com uma cor que o time ainda não usa; as letras saem do nome. */
const blank = (): AgentInput => {
  const project = currentProject();
  return { name: "", purpose: "", provider: "claude", model: null, mode: "ask", web: true, ...look(nextHue(useAgents.getState().agents.map((a) => a.icon))), cwd: project?.repo ?? "", isolate: false, ...(project ? { projectId: project.id } : {}) };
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
  // Com a API key como fonte, um agente do Claude roda pela chave: não depende do Claude Code instalado.
  const byKey = useSettings((s) => form.provider === "claude" && s.settings?.provider === "api" && s.settings.hasApiKey);
  const blocked = !byKey && plan !== undefined && (!plan.available || !plan.signedIn);

  const submit = async () => {
    setBusy(true);
    await save(formProject ? { ...form, cwd: formProject.repo } : form);
    setBusy(false);
  };

  return (
    <div className="agent-form-wrap">
      <div className="agent-form">
        <div className="agent-look">
          <AgentAvatar icon={form.icon} name={form.name} size={88} />
          <div className="agent-look-fields">
            <label className="agent-look-letters">
              <span className="field-label">{t("Letras")}</span>
              <input
                value={readIcon(form.icon).letters ?? ""}
                onChange={(e) => patch(look(readIcon(form.icon).hue, e.target.value))}
                placeholder={initials(form.name || t("Novo agente"))}
                maxLength={2}
                spellCheck={false}
                aria-describedby="agent-look-hint"
              />
            </label>
            <div className="agent-look-hues" role="radiogroup" aria-label={t("Cor do agente")}>
              {HUES.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  role="radio"
                  aria-checked={readIcon(form.icon).hue === h.id}
                  aria-label={t(h.label)}
                  title={t(h.label)}
                  className={`agent-hue${readIcon(form.icon).hue === h.id ? " on" : ""}`}
                  style={{ background: h.color }}
                  onClick={() => patch(look(h.id, readIcon(form.icon).letters))}
                />
              ))}
            </div>
            <span id="agent-look-hint" className="field-hint">
              {t("As letras saem do nome; escreva outras para trocar.")}
            </span>
          </div>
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
            {byKey
              ? t("Usa a sua API key da Anthropic (conta por uso na sua conta).")
              : !plan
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
                <AgentAvatar icon={s.icon} name={s.name} size={44} />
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

/** Área de Agentes: a lista à esquerda e, à direita, a configuração do agente (ou as ferramentas MCP). */
export function AgentsView() {
  const agents = useAgents((s) => s.agents);
  const loaded = useAgents((s) => s.loaded);
  const selectedId = useAgents((s) => s.selectedId);
  const select = useAgents((s) => s.select);
  const [query, setQuery] = useState("");
  // O lado direito: o agente escolhido, as skills ou as ferramentas (as duas últimas valem para todos os agentes).
  const [pane, setPane] = useState<"agent" | "skills" | "tools">("agent");
  const [skillCount, setSkillCount] = useState<number | null>(null);

  useEffect(() => {
    void useAgents.getState().load();
    void useUsage.getState().loadPlans();
  }, []);
  useEffect(() => void bridge.skills.list().then((l) => setSkillCount(l.length)), [pane]);

  const selected = agents.find((a) => a.id === selectedId) ?? null;
  const project = useCurrentProject();
  const shown = agents.filter((a) => a.name.toLowerCase().includes(query.trim().toLowerCase()) && (!project || !a.projectId || a.projectId === project.id));

  return (
    <main className="agents" aria-label={t("Agentes")}>
      <aside className="agents-list">
        <div className="agents-list-head">
          <label className="sess-search">
            <Search size={13} aria-hidden />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("Buscar")} aria-label={t("Buscar agente")} spellCheck={false} />
          </label>
          <button
            className="icon-btn"
            onClick={() => {
              setPane("agent");
              select(null);
            }}
            title={t("Criar um agente")}
            aria-label={t("Criar um agente")}
          >
            <Plus size={16} />
          </button>
        </div>
        {loaded && agents.length === 0 && <p className="muted agents-empty">{t("Crie o seu primeiro agente ao lado.")}</p>}
        {shown.map((a) => (
          <button
            key={a.id}
            className={`agent-item${a.id === selectedId && pane === "agent" ? " on" : ""}`}
            onClick={() => {
              setPane("agent");
              select(a.id);
            }}
            title={a.purpose || a.name}
          >
            <AgentAvatar icon={a.icon} name={a.name} size={24} />
            <span className="agent-item-text">
              <strong>{a.name}</strong>
              <span className="muted">{a.provider === "claude" ? "Claude" : "Codex"}</span>
            </span>
          </button>
        ))}
        <span className="spacer" />
        <span className="team-label agents-all-label">{t("Para todos os agentes")}</span>
        <button className={`agent-item agent-tools${pane === "skills" ? " on" : ""}`} onClick={() => setPane("skills")} title={t("Instruções prontas do skills.sh que os agentes seguem quando o pedido combina.")}>
          <BookOpen size={16} aria-hidden />
          <span className="agent-item-text">
            <strong>{t("Skills")}</strong>
            <span className="muted">{skillCount ? t("{n} instaladas", { n: skillCount }) : t("do skills.sh")}</span>
          </span>
        </button>
        <button className={`agent-item agent-tools${pane === "tools" ? " on" : ""}`} onClick={() => setPane("tools")} title={t("Servidores MCP: banco de dados, GitHub, Figma… Cada agente liga as que usa.")}>
          <Plug size={16} aria-hidden />
          <span className="agent-item-text">
            <strong>{t("Ferramentas")}</strong>
            <span className="muted">{t("servidores MCP")}</span>
          </span>
        </button>
      </aside>
      <section className="agents-main">{pane === "tools" ? <McpView /> : pane === "skills" ? <SkillsView /> : <AgentForm agent={selected} />}</section>
    </main>
  );
}
