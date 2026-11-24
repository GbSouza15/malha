import { Bot, Brain, FolderOpen, Plus, RefreshCw, ScrollText, Trash2, PackageOpen, Workflow } from "lucide-react";
import { useEffect, useState } from "react";
import type { AgentInput, Project, ProjectInstructions } from "../../../shared/api";
import type { AgentProfile } from "@malha/conversation";
import { newDocument, openRecentDocument } from "../lib/commands";
import { errorText } from "../lib/errors";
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

/** A pasta do projeto: trocar aqui muda onde a conversa, os pipelines e os agentes do projeto trabalham. */
function FolderSection({ project }: { project: Project }) {
  const error = useProjects((s) => s.error);
  const change = async () => {
    const dir = await bridge.pickDirectory();
    if (!dir || dir === project.repo) return;
    await useProjects.getState().save({ id: project.id, name: project.name, repo: dir, icon: project.icon });
  };
  return (
    <div className="pj-section">
      <div className="pj-section-head">
        <FolderOpen size={16} aria-hidden />
        <strong>{t("Pasta")}</strong>
      </div>
      <div className="row">
        <code className="pj-path" title={project.repo}>
          {project.repo}
        </code>
        <button onClick={() => void change()}>{t("Trocar…")}</button>
      </div>
      <p className="field-hint">{t("A conversa dos pipelines e os agentes deste projeto trabalham aqui. Trocou a pasta, muda para todos eles.")}</p>
      {error && <p className="field-error">{error}</p>}
    </div>
  );
}

/** O CLAUDE.md da pasta: as instruções que todo agente recebe em cada pedido. */
function InstructionsSection({ project }: { project: Project }) {
  const [saved, setSaved] = useState<ProjectInstructions | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setSaved(null);
    setError(null);
    bridge.projects
      .instructions(project.id)
      .then((r) => {
        if (!alive) return;
        setSaved(r);
        setText(r.text);
      })
      .catch((err) => alive && setError(errorText(err)));
    return () => {
      alive = false;
    };
  }, [project.id, project.repo]);

  const dirty = saved !== null && text !== saved.text;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await bridge.projects.setInstructions(project.id, text);
      setSaved(r);
      setText(r.text);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pj-section">
      <div className="pj-section-head">
        <ScrollText size={16} aria-hidden />
        <strong>{t("Instruções para os agentes")}</strong>
        <code className="muted">CLAUDE.md</code>
        <span className="spacer" />
        {saved && <span className="muted">{saved.exists ? t("{n} caracteres", { n: saved.text.length.toLocaleString(intlLocale()) }) : t("ainda não existe")}</span>}
      </div>
      <p className="field-hint">
        {t("Fica na pasta do projeto ({path}) e vai em todo pedido de todo agente que trabalhar nela. Bom para o que é, as regras, a stack e o que não pode ser quebrado.", { path: saved?.path ?? `${project.repo}\\CLAUDE.md` })}
      </p>
      {error && <p className="field-error">{error}</p>}
      <textarea
        className="pj-memory-text pj-instructions"
        value={text}
        onChange={(e) => setText(e.target.value)}
        disabled={saved === null}
        placeholder={t("Escreva as instruções e salve: o arquivo é criado na pasta do projeto.")}
        spellCheck={false}
      />
      {dirty && (
        <div className="row">
          <button className="primary" disabled={busy} onClick={() => void save()}>
            {saved?.exists ? t("Salvar as instruções") : t("Criar o CLAUDE.md")}
          </button>
          <button disabled={busy} onClick={() => setText(saved?.text ?? "")}>
            {t("Desfazer")}
          </button>
        </div>
      )}
    </div>
  );
}

/** Os pipelines do projeto: abrir, tirar, criar e trazer um que já existe. */
function PipelinesSection({ project }: { project: Project }) {
  const items = useLibrary((s) => s.items);
  const mine = items.filter((i) => i.projectId === project.id);
  const others = items.filter((i) => i.projectId !== project.id);
  const projects = useProjects((s) => s.list);
  const where = (id?: string) => projects.find((p) => p.id === id)?.name;
  const go = () => {
    useProjects.getState().select(project.id);
    useUi.getState().setView("pipelines");
  };
  return (
    <div className="pj-section">
      <div className="pj-section-head">
        <Workflow size={16} aria-hidden />
        <strong>{t("Pipelines")}</strong>
        <span className="muted">{mine.length}</span>
      </div>
      {mine.length === 0 ? (
        <p className="field-hint">{t("Nenhum pipeline neste projeto ainda.")}</p>
      ) : (
        <ul className="pj-list">
          {mine.map((i) => (
            <li key={i.path}>
              <span className="pj-list-name" title={i.path}>
                {i.name}
              </span>
              <button
                className="link-btn"
                onClick={() => {
                  go();
                  void openRecentDocument(i.path);
                }}
              >
                {t("Abrir")}
              </button>
              <button className="link-btn" onClick={() => void useLibrary.getState().assign(i.path, null)} title={t("Continua em Meus pipelines, sem projeto")}>
                {t("Tirar")}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="row pj-list-actions">
        <button
          onClick={() => {
            go();
            newDocument();
          }}
          title={t("Ao salvar, ele entra neste projeto")}
        >
          <Plus size={14} aria-hidden /> {t("Novo pipeline")}
        </button>
        {others.length > 0 && (
          <select value="" onChange={(e) => e.target.value && void useLibrary.getState().assign(e.target.value, project.id)} aria-label={t("Trazer um pipeline existente")}>
            <option value="">{t("Trazer um existente…")}</option>
            {others.map((i) => (
              <option key={i.path} value={i.path}>
                {i.name}
                {where(i.projectId) ? ` (${where(i.projectId)})` : ""}
              </option>
            ))}
          </select>
        )}
      </div>
    </div>
  );
}

/** Os agentes do projeto: editar, tirar, criar e trazer um geral (ou de outro projeto). */
function AgentsSection({ project }: { project: Project }) {
  const agents = useAgents((s) => s.agents);
  const mine = agents.filter((a) => a.projectId === project.id);
  const others = agents.filter((a) => a.projectId !== project.id);
  const projects = useProjects((s) => s.list);
  const where = (id?: string) => (id ? projects.find((p) => p.id === id)?.name : t("geral"));
  const save = (a: AgentProfile, patch: Partial<AgentInput>) => void useAgents.getState().save({ ...a, ...patch });
  const go = () => {
    useProjects.getState().select(project.id);
    useUi.getState().setView("agents");
  };
  return (
    <div className="pj-section">
      <div className="pj-section-head">
        <Bot size={16} aria-hidden />
        <strong>{t("Agentes")}</strong>
        <span className="muted">{mine.length}</span>
      </div>
      {mine.length === 0 ? (
        <p className="field-hint">{t("Nenhum agente deste projeto. Agentes gerais também trabalham nos pipelines dele.")}</p>
      ) : (
        <ul className="pj-list">
          {mine.map((a) => (
            <li key={a.id}>
              <AgentAvatar icon={a.icon} size={22} still />
              <span className="pj-list-name">{a.name}</span>
              <button
                className="link-btn"
                onClick={() => {
                  go();
                  useAgents.getState().select(a.id);
                  useAgents.getState().setEditing(true);
                }}
              >
                {t("Editar")}
              </button>
              <button className="link-btn" onClick={() => save(a, { projectId: undefined })} title={t("Vira um agente geral")}>
                {t("Tirar")}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="row pj-list-actions">
        <button
          onClick={() => {
            go();
            useAgents.getState().select(null);
          }}
        >
          <Plus size={14} aria-hidden /> {t("Novo agente")}
        </button>
        {others.length > 0 && (
          <select
            value=""
            onChange={(e) => {
              const a = others.find((x) => x.id === e.target.value);
              if (a) save(a, { projectId: project.id, cwd: project.repo });
            }}
            aria-label={t("Trazer um agente existente")}
          >
            <option value="">{t("Trazer um existente…")}</option>
            {others.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({where(a.projectId)})
              </option>
            ))}
          </select>
        )}
      </div>
    </div>
  );
}

function ProjectDetail({ project }: { project: Project }) {
  const status = useProjects((s) => s.status[project.id]);
  const mapping = useProjects((s) => s.mapping?.projectId === project.id);
  const error = useProjects((s) => s.error);
  const [memory, setMemory] = useState(project.memory ?? "");
  const [name, setName] = useState(project.name);
  const [icon, setIcon] = useState(project.icon);
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    setMemory(project.memory ?? "");
    setName(project.name);
    setIcon(project.icon);
  }, [project.id, project.memory, project.name, project.icon]);
  useEffect(() => void useProjects.getState().loadStatus(project.id), [project.id, project.memoryHead, project.repo]);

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

      <FolderSection project={project} />
      <InstructionsSection project={project} />
      <div className="pj-columns">
        <PipelinesSection project={project} />
        <AgentsSection project={project} />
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
