import { Brain, FolderOpen, Plus, RefreshCw, Trash2, PackageOpen } from "lucide-react";
import { useEffect, useState } from "react";
import type { Project } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { COSMOS, COSMOS_KEYS, cosmosOf } from "../lib/cosmos";
import { intlLocale, t } from "../lib/i18n";
import { baseName } from "../lib/projectPath";
import { useAgents } from "../state/agents";
import { useLibrary } from "../state/library";
import { useProjects } from "../state/projects";
import { useUi } from "../state/ui";
import { AgentAvatar } from "./cosmos/AgentAvatar";
import { exportPackage } from "./PackageDialog";

// Projetos: um espaço de trabalho por aplicação. Cada um tem a pasta da aplicação, os agentes e pipelines dele e a
// memória do projeto: o resumo que todo agente recebe antes de trabalhar ali (fica só no Malha).

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString(intlLocale(), { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "");

function NewProject({ onDone }: { onDone(p: Project | null): void }) {
  const [name, setName] = useState("");
  const [repo, setRepo] = useState("");
  const error = useProjects((s) => s.error);
  const create = async () => {
    const p = await useProjects.getState().save({ name, repo, icon: COSMOS_KEYS[Math.floor(Math.random() * COSMOS_KEYS.length)]! });
    if (p) onDone(p);
  };
  return (
    <div className="pj-new">
      <label className="field">
        <span className="field-label">{t("Nome do projeto")}</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("Loja online")} autoFocus />
      </label>
      <label className="field">
        <span className="field-label">{t("Pasta da aplicação")}</span>
        <div className="row">
          <input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="C:\\projetos\\loja" spellCheck={false} />
          <button
            type="button"
            onClick={async () => {
              const dir = await bridge.pickDirectory();
              if (dir) {
                setRepo(dir);
                if (!name.trim()) setName(baseName(dir));
              }
            }}
          >
            <FolderOpen size={14} aria-hidden /> {t("Escolher…")}
          </button>
        </div>
        <span className="field-hint">{t("Tudo o que rodar dentro desta pasta passa a ser deste projeto, e os agentes que trabalharem nela recebem a memória do projeto.")}</span>
      </label>
      {error && <p className="field-error">{error}</p>}
      <div className="row">
        <button className="primary" disabled={!name.trim() || !repo.trim()} onClick={() => void create()}>
          {t("Criar projeto")}
        </button>
        <button onClick={() => onDone(null)}>{t("Cancelar")}</button>
      </div>
    </div>
  );
}

function ProjectDetail({ project }: { project: Project }) {
  const status = useProjects((s) => s.status[project.id]);
  const mapping = useProjects((s) => s.mapping?.projectId === project.id);
  const error = useProjects((s) => s.error);
  // Filtra fora do seletor: um seletor que devolve uma lista nova a cada leitura faz o React redesenhar sem parar
  const allAgents = useAgents((s) => s.agents);
  const allPipelines = useLibrary((s) => s.items);
  const agents = allAgents.filter((a) => a.projectId === project.id);
  const pipelines = allPipelines.filter((i) => i.projectId === project.id);
  const [memory, setMemory] = useState(project.memory ?? "");
  const [name, setName] = useState(project.name);
  const [icon, setIcon] = useState(project.icon);
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    setMemory(project.memory ?? "");
    setName(project.name);
    setIcon(project.icon);
  }, [project.id, project.memory, project.name, project.icon]);
  useEffect(() => void useProjects.getState().loadStatus(project.id), [project.id, project.memoryHead]);

  const dirtyMemory = memory !== (project.memory ?? "");
  const behind = status?.commitsSince ?? 0;
  const remove = () => {
    if (!window.confirm(t("Apagar o projeto \"{name}\"?\n\nSó o projeto some: os agentes dele viram gerais, e os pipelines, os arquivos e o histórico continuam.", { name: project.name }))) return;
    void useProjects.getState().remove(project.id);
  };

  return (
    <section className="pj-detail" aria-label={project.name}>
      <header className="pj-detail-head">
        <button className="pj-avatar-btn" onClick={() => setPicking((p) => !p)} title={t("Trocar o avatar")}>
          <AgentAvatar icon={icon} size={56} />
        </button>
        <div className="pj-detail-title">
          <input className="pj-name" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== project.name && void useProjects.getState().save({ id: project.id, name, repo: project.repo, icon })} aria-label={t("Nome do projeto")} />
          <code title={project.repo}>{project.repo}</code>
        </div>
        <span className="spacer" />
        <button onClick={() => void exportPackage({ kind: "project", projectId: project.id })} title={t("Um arquivo .malha com os pipelines e agentes deste projeto (sem chaves nem pastas)")}>
          <PackageOpen size={14} aria-hidden /> {t("Exportar o projeto")}
        </button>
        <button className="danger" onClick={remove}>
          <Trash2 size={14} aria-hidden /> {t("Apagar projeto")}
        </button>
      </header>
      {picking && (
        <div className="pj-icons">
          {COSMOS_KEYS.map((k) => (
            <button
              key={k}
              className={`agent-icon-btn${cosmosOf(icon) === k ? " on" : ""}`}
              title={t(COSMOS[k].name)}
              onClick={() => {
                setIcon(k);
                setPicking(false);
                void useProjects.getState().save({ id: project.id, name: project.name, repo: project.repo, icon: k });
              }}
            >
              <AgentAvatar icon={k} size={30} still />
            </button>
          ))}
        </div>
      )}

      <div className="pj-counts">
        <span>{agents.length === 1 ? t("1 agente do projeto") : t("{n} agentes do projeto", { n: agents.length })}</span>
        <span>{pipelines.length === 1 ? t("1 pipeline") : t("{n} pipelines", { n: pipelines.length })}</span>
        <button
          onClick={() => {
            useProjects.getState().select(project.id);
            useUi.getState().setView("agents");
          }}
        >
          {t("Ver os agentes")}
        </button>
        <button
          onClick={() => {
            useProjects.getState().select(project.id);
            useUi.getState().setView("pipelines");
          }}
        >
          {t("Ver os pipelines")}
        </button>
      </div>

      <div className="pj-memory">
        <div className="pj-memory-head">
          <Brain size={16} aria-hidden />
          <strong>{t("Memória do projeto")}</strong>
          <span className="muted">
            {project.memory
              ? behind > 0
                ? behind === 1
                  ? t("feita em {when} · o projeto teve 1 commit desde então", { when: when(project.memoryAt) })
                  : t("feita em {when} · o projeto teve {n} commits desde então", { when: when(project.memoryAt), n: behind })
                : t("feita em {when}", { when: when(project.memoryAt) })
              : t("ainda não existe")}
          </span>
          <span className="spacer" />
          <button className={project.memory && behind === 0 ? "" : "primary"} disabled={mapping} onClick={() => void useProjects.getState().map(project.id)} title={t("Um agente lê o repositório (só lê) e escreve o resumo")}>
            <RefreshCw size={14} aria-hidden /> {mapping ? t("Mapeando…") : project.memory ? t("Atualizar a memória") : t("Mapear o projeto")}
          </button>
        </div>
        <p className="field-hint">
          {t("Todo agente que trabalhar na pasta deste projeto recebe este texto antes de começar: o que é, as tecnologias, a estrutura, os comandos, as convenções e os cuidados. Você pode editar à vontade. Fica só no Malha.")}
        </p>
        {error && <p className="field-error">{error}</p>}
        <textarea className="pj-memory-text" value={memory} onChange={(e) => setMemory(e.target.value)} placeholder={t("Clique em “Mapear o projeto” para um agente escrever, ou escreva você mesmo.")} spellCheck={false} />
        {dirtyMemory && (
          <div className="row">
            <button className="primary" onClick={() => void useProjects.getState().setMemory(project.id, memory)}>
              {t("Salvar a memória")}
            </button>
            <button onClick={() => setMemory(project.memory ?? "")}>{t("Desfazer")}</button>
          </div>
        )}
      </div>
    </section>
  );
}

export function ProjectsView() {
  const list = useProjects((s) => s.list);
  const currentId = useProjects((s) => s.currentId);
  const [open, setOpen] = useState<string | null>(currentId);
  const [creating, setCreating] = useState(false);
  const agents = useAgents((s) => s.agents);
  const items = useLibrary((s) => s.items);

  useEffect(() => {
    void useProjects.getState().load();
    void useAgents.getState().load();
    void useLibrary.getState().load();
  }, []);
  const selected = list.find((p) => p.id === open) ?? null;

  return (
    <main className="page projects">
      <div className="page-inner">
        <header className="page-head">
          <div>
            <h1>{t("Projetos")}</h1>
            <p className="muted">{t("Um espaço de trabalho por aplicação: a pasta dela, os agentes e pipelines dela, e a memória que todo agente recebe.")}</p>
          </div>
          <button className="primary" onClick={() => setCreating(true)}>
            <Plus size={14} aria-hidden /> {t("Novo projeto")}
          </button>
        </header>

        {creating && (
          <NewProject
            onDone={(p) => {
              setCreating(false);
              if (p) {
                setOpen(p.id);
                useProjects.getState().select(p.id);
              }
            }}
          />
        )}

        {list.length === 0 && !creating ? (
          <div className="pj-empty">
            <p>{t("Nenhum projeto ainda. Crie um para cada aplicação em que você trabalha: os agentes passam a conhecer o projeto antes de mexer nele.")}</p>
            <button className="primary" onClick={() => setCreating(true)}>
              {t("Criar o primeiro projeto")}
            </button>
          </div>
        ) : (
          <div className="pj-grid">
            {list.map((p) => {
              const nAgents = agents.filter((a) => a.projectId === p.id).length;
              const nPipes = items.filter((i) => i.projectId === p.id).length;
              return (
                <button key={p.id} className={`pj-card${p.id === open ? " on" : ""}`} onClick={() => setOpen(p.id)}>
                  <AgentAvatar icon={p.icon} size={40} still />
                  <span className="pj-card-text">
                    <strong>{p.name}</strong>
                    <span className="muted">{p.repo}</span>
                    <span className="pj-card-meta">
                      {nAgents === 1 ? t("1 agente") : t("{n} agentes", { n: nAgents })} · {nPipes === 1 ? t("1 pipeline") : t("{n} pipelines", { n: nPipes })} ·{" "}
                      {p.memory ? t("com memória") : t("sem memória")}
                    </span>
                  </span>
                  {p.id === currentId && <span className="pj-current">{t("em uso")}</span>}
                </button>
              );
            })}
          </div>
        )}

        {selected && <ProjectDetail key={selected.id} project={selected} />}
      </div>
    </main>
  );
}
