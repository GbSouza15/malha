import { Bot, ChartColumn, ChevronRight, PanelLeftClose, PanelLeftOpen, ClockArrowLeft, Milestone, Ticket, Plug, Activity, FilePlus, ChevronsUpDown, FolderKanban, FolderOpen, GitCompare, House, MessagesSquare, LayoutTemplate, RotateCw, Save, SaveAll, Settings, SlidersHorizontal, UserRound, Workflow, X, Zap, Send, Smartphone, Store, Search, type LucideIcon, Package, PackageOpen } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { isSimulated } from "../lib/bridge";
import { t } from "../lib/i18n";
import { baseName } from "../lib/projectPath";
import { currentValidation, newDocument, openDocument, openRecentDocument, saveDocument } from "../lib/commands";
import { exportPackage, usePackages } from "./PackageDialog";
import { useAccount } from "../state/account";
import { useEditor } from "../state/editor";
import { useLibrary } from "../state/library";
import { useUi } from "../state/ui";
import { useUpdate } from "../state/update";
import { Logo } from "./icons";
import { AgentAvatar } from "./cosmos/AgentAvatar";
import { useCurrentProject, useProjects } from "../state/projects";
import { useState as useLocalState } from "react";
import { loadPref, savePref } from "../lib/prefs";
import { UsageMini } from "./UsageView";
import { useActivitiesBadge } from "./ActivitiesPanel";
import { useActivities } from "../state/activities";

/** Recolhe o menu para só os ícones (e abre de novo). */
function CollapseButton() {
  const collapsed = useUi((s) => s.navCollapsed);
  const set = useUi((s) => s.setNavCollapsed);
  const Icon = collapsed ? PanelLeftOpen : PanelLeftClose;
  return (
    <button className="icon-btn nav-collapse" onClick={() => set(!collapsed)} aria-label={collapsed ? t("Abrir o menu") : t("Recolher o menu")} title={collapsed ? t("Abrir o menu") : t("Recolher o menu (só os ícones)")}>
      <Icon size={16} />
    </button>
  );
}

/** Áreas para quem quer ir além da conversa: a revisão por autoria, o canvas de pipelines, gatilhos, tickets, ferramentas e a linha do tempo. */
const ADVANCED_VIEWS = ["review", "pipelines", "triggers", "tickets", "tools", "timeline"] as const;

function AdvancedNav({ view, setView }: { view: string; setView(v: (typeof ADVANCED_VIEWS)[number]): void }) {
  const inside = (ADVANCED_VIEWS as readonly string[]).includes(view);
  const [open, setOpen] = useLocalState(() => loadPref("malha.nav.advanced") === "1");
  const shown = open || inside;
  const toggle = () => {
    savePref("malha.nav.advanced", open ? "0" : "1");
    setOpen(!open);
  };
  return (
    <>
      <button className={`nav-advanced${shown ? " open" : ""}`} onClick={toggle} aria-expanded={shown} title={t("O canvas de pipelines e as áreas para quem quer ir além da conversa")}>
        <ChevronRight size={13} aria-hidden /> {t("Avançado")}
      </button>
      {shown && (
        <div className="nav-sub">
          <NavItem icon={GitCompare} label={t("Revisão")} hint={t("O que os agentes e o time mudaram no código, com quem fez cada trecho")} active={view === "review"} onClick={() => setView("review")} />
          <NavItem icon={Workflow} label={t("Pipelines")} hint={t("Monte fluxos de agentes no canvas e execute")} active={view === "pipelines"} onClick={() => setView("pipelines")} />
          <NavItem icon={Zap} label={t("Gatilhos")} hint={t("Pipelines que rodam sozinhos: por horário, arquivo ou webhook")} active={view === "triggers"} onClick={() => setView("triggers")} />
          <NavItem icon={Ticket} label={t("Tickets")} hint={t("Issues do GitHub que um agente resolve e entrega como pull request")} active={view === "tickets"} onClick={() => setView("tickets")} />
          <NavItem icon={Plug} label={t("Ferramentas")} hint={t("Servidores MCP (navegador, banco de dados, sistemas) que os agentes podem usar")} active={view === "tools"} onClick={() => setView("tools")} />
          <NavItem icon={Milestone} label={t("Linha do tempo")} hint={t("Tudo o que aconteceu no projeto: execuções, aprovações, merges, PRs e lições, com quem fez e quanto custou")} active={view === "timeline"} onClick={() => setView("timeline")} />
        </div>
      )}
    </>
  );
}

function NavItem({
  icon: Icon,
  label,
  hint,
  kbd,
  active,
  badge,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  hint: string;
  kbd?: string;
  active?: boolean;
  badge?: ReactNode;
  onClick: () => void;
}) {
  return (
    <button className={`nav-item${active ? " on" : ""}`} onClick={onClick} title={hint}>
      <Icon size={16} strokeWidth={1.9} aria-hidden />
      <span className="nav-label">{label}</span>
      {kbd && <kbd>{kbd}</kbd>}
      {badge}
    </button>
  );
}

const samePath = (a: string | null, b: string) => !!a && a.toLowerCase() === b.toLowerCase();

/** Os pipelines salvos ou abertos: um clique abre. Tirar da lista não apaga o arquivo. */
/** O projeto em uso: troca o que as áreas mostram. "Todos os projetos" mostra tudo. */
function ProjectSwitcher() {
  const list = useProjects((s) => s.list);
  const current = useCurrentProject();
  const [open, setOpen] = useLocalState(false);
  const pick = (id: string | null) => {
    useProjects.getState().select(id);
    setOpen(false);
  };
  return (
    <div className="pj-switch">
      <button className="pj-switch-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open} title={current ? current.repo : t("Mostrando tudo, de todos os projetos")}>
        {current ? <AgentAvatar icon={current.icon} size={22} still /> : <FolderKanban size={16} aria-hidden />}
        <span className="pj-switch-name">{current ? current.name : t("Todos os projetos")}</span>
        <ChevronsUpDown size={14} aria-hidden />
      </button>
      {open && (
        <div className="pj-switch-menu" role="menu">
          <button role="menuitem" className={!current ? "on" : undefined} onClick={() => pick(null)}>
            <FolderKanban size={15} aria-hidden /> {t("Todos os projetos")}
          </button>
          {list.map((p) => (
            <button key={p.id} role="menuitem" className={current?.id === p.id ? "on" : undefined} onClick={() => pick(p.id)} title={p.repo}>
              <AgentAvatar icon={p.icon} size={18} still /> {p.name}
            </button>
          ))}
          <button
            role="menuitem"
            className="pj-switch-manage"
            onClick={() => {
              setOpen(false);
              useUi.getState().setView("projects");
            }}
          >
            {t("Gerenciar projetos…")}
          </button>
        </div>
      )}
    </div>
  );
}

function MyPipelines() {
  const project = useCurrentProject();
  const items = useLibrary((s) => s.items).filter((i) => !project || i.projectId === project.id);
  const load = useLibrary((s) => s.load);
  const forget = useLibrary((s) => s.forget);
  const filePath = useEditor((s) => s.filePath);
  const dirty = useEditor((s) => s.dirty);

  useEffect(() => void load(), [load]);

  return (
    <div className="nav-group">
      <span className="section-label">{t("Meus pipelines")}</span>
      {items.length === 0 ? (
        <p className="nav-empty">{project ? t("Os pipelines que você salvar neste projeto aparecem aqui.") : t("Os pipelines que você salvar ou abrir aparecem aqui.")}</p>
      ) : (
        items.map((item) => {
          const active = samePath(filePath, item.path);
          return (
            <div key={item.path} className={`lib-item${active ? " on" : ""}`}>
              <button className="lib-open" onClick={() => void openRecentDocument(item.path)} title={item.path}>
                <Workflow size={15} strokeWidth={1.9} aria-hidden />
                <span className="nav-label">{item.name}</span>
                {active && dirty && <span className="lib-dirty" title={t("Alterações não salvas")} />}
              </button>
              <button
                className="lib-forget icon-btn"
                onClick={() => void forget(item.path)}
                title={t("Tirar da lista (o arquivo continua no disco)")}
                aria-label={t("Tirar {name} da lista", { name: item.name })}
              >
                <X size={13} />
              </button>
            </div>
          );
        })
      )}
    </div>
  );
}

/** Coluna da esquerda: o pipeline aberto, o que fazer com o arquivo e o resto do app. */
function ActivitiesNav() {
  const { running, waiting } = useActivitiesBadge();
  const open = useActivities((s) => s.open);
  return (
    <NavItem
      icon={Activity}
      label={t("Atividades")}
      hint={t("O que está rodando agora: várias execuções ao mesmo tempo")}
      active={open}
      onClick={() => useActivities.getState().setOpen(!open)}
      badge={
        running > 0 ? (
          <span className={`nav-badge${waiting ? " is-waiting" : ""}`} title={waiting ? t("Alguma execução espera você") : undefined}>
            {running}
          </span>
        ) : null
      }
    />
  );
}

export function Sidebar() {
  const name = useEditor((s) => s.meta.name);
  const dirty = useEditor((s) => s.dirty);
  const filePath = useEditor((s) => s.filePath);
  const clearSelection = useEditor((s) => s.clearSelection);
  const pipelineOpen = useUi((s) => s.pipelinePanelOpen);
  const setPipelinePanel = useUi((s) => s.setPipelinePanel);
  const setHistory = useUi((s) => s.setHistory);
  const setSettings = useUi((s) => s.setSettings);
  const setTemplates = useUi((s) => s.setTemplates);
  const setAccount = useUi((s) => s.setAccount);
  const account = useAccount((s) => s.status);
  const version = useUpdate((s) => s.info?.version);
  const update = useUpdate((s) => s.status);
  const checkUpdate = useUpdate((s) => s.check);
  const installUpdate = useUpdate((s) => s.install);
  const view = useUi((s) => s.view);
  const setView = useUi((s) => s.setView);

  const fileName = filePath ? baseName(filePath) : undefined;
  const saveState = dirty ? t("Alterações não salvas") : fileName ? t("Salvo em {file}", { file: fileName }) : t("Ainda não salvo");

  return (
    <nav className="sidebar" aria-label={t("Menu")}>
      <div className="sidebar-brand">
        <button className="brand-home" onClick={() => setView("home")} title={t("Tela de início")} aria-label={t("Tela de início")}>
          <Logo />
          <span className="brand">Malha</span>
        </button>
        {isSimulated && (
          <span className="chip chip-warn" title={t("Sem Electron: a execução é simulada e não chama a IA")}>
            {t("simulado")}
          </span>
        )}
        <CollapseButton />
      </div>

      <ProjectSwitcher />

      <div className="nav-group" aria-label={t("Áreas do app")}>
        <NavItem icon={Search} label={t("Procurar…")} hint={t("Vá para qualquer tela, projeto ou comando pelo teclado")} kbd="Ctrl K" onClick={() => useUi.setState({ paletteOpen: true })} />
        <NavItem icon={House} label={t("Início")} hint={t("A tela de início: a cena do dia, o uso e os atalhos")} active={view === "home"} onClick={() => setView("home")} />
        <NavItem icon={MessagesSquare} label={t("Conversa")} hint={t("Peça ao Dev do projeto como pediria ao Claude: ele faz o trabalho e chama o Organizador e o Revisor quando vale a pena")} active={view === "team"} onClick={() => setView("team")} />
        <NavItem icon={FolderKanban} label={t("Projetos")} hint={t("Um espaço por aplicação: a pasta, os agentes, os pipelines e a memória dela")} active={view === "projects"} onClick={() => setView("projects")} />
        <NavItem icon={Bot} label={t("Agentes")} hint={t("Crie agentes e converse com eles, usando a sua assinatura")} active={view === "agents"} onClick={() => setView("agents")} />
        <NavItem icon={Store} label={t("Loja")} hint={t("Conecte o time aos apps que você usa: e-mail, navegador, mensagens, issues, pagamentos")} active={view === "store"} onClick={() => setView("store")} />
        <NavItem icon={Send} label={t("Ações")} hint={t("Passos prontos que o time usa para falar com serviços de fora: mandar mensagem, avisar, postar")} active={view === "actions"} onClick={() => setView("actions")} />
        <NavItem icon={Smartphone} label={t("Celular")} hint={t("Fale com o time pelo Telegram, de qualquer lugar")} active={view === "phone"} onClick={() => setView("phone")} />
        <ActivitiesNav />
        <NavItem icon={ChartColumn} label={t("Uso")} hint={t("Limites do plano e consumo da semana e do mês")} active={view === "usage"} onClick={() => setView("usage")} />
        <AdvancedNav view={view} setView={setView} />
      </div>

      {view === "pipelines" && (
        <>
      <section className="doc-card" aria-label={t("Pipeline aberto")}>
        <span className="section-label">{t("Pipeline aberto")}</span>
        <div className="doc-name" title={name}>
          {name}
        </div>
        <div className={`doc-state${dirty ? " is-dirty" : ""}`} title={filePath ?? undefined}>
          <span className="dot" aria-hidden />
          {saveState}
        </div>
        <button
          className={`doc-settings${pipelineOpen ? " on" : ""}`}
          onClick={() => setPipelinePanel(!pipelineOpen)}
          title={t("Nome, etapa de entrada e limites de segurança (visitas e orçamento)")}
        >
          <SlidersHorizontal size={14} aria-hidden />
          {t("Ajustes do pipeline")}
        </button>
      </section>

      <MyPipelines />

      <div className="nav-group">
        <span className="section-label">{t("Arquivo")}</span>
        <NavItem icon={FilePlus} label={t("Novo pipeline")} hint={t("Começa um pipeline em branco")} onClick={newDocument} />
        <NavItem icon={FolderOpen} label={t("Abrir…")} hint={t("Abre um pipeline salvo (.json)")} kbd="Ctrl O" onClick={() => void openDocument()} />
        <NavItem icon={Save} label={t("Salvar")} hint={t("Grava o pipeline no arquivo")} kbd="Ctrl S" onClick={() => void saveDocument(false)} />
        <NavItem icon={SaveAll} label={t("Salvar como…")} hint={t("Grava uma cópia em outro arquivo")} onClick={() => void saveDocument(true)} />
        <NavItem icon={LayoutTemplate} label={t("Modelos prontos")} hint={t("Pipelines prontos para começar e ajustar")} onClick={() => setTemplates(true)} />
        <NavItem
          icon={PackageOpen}
          label={t("Exportar pacote…")}
          hint={t("Um arquivo .malha com este pipeline e os agentes, lições e ferramentas que ele usa (sem chaves), para mandar a alguém")}
          onClick={() => {
            const v = currentValidation();
            if (!v.ok) return useUi.getState().notify({ kind: "error", text: t("Corrija o pipeline antes de exportar.") });
            void exportPackage({ kind: "pipeline", graph: v.graph });
          }}
        />
        <NavItem icon={Package} label={t("Importar pacote…")} hint={t("Abre um arquivo .malha (também dá para arrastar o arquivo para a janela)")} onClick={() => void usePackages.getState().open()} />
      </div>

      <div className="nav-group">
        <span className="section-label">{t("Execuções")}</span>
        <NavItem icon={ClockArrowLeft} label={t("Histórico")} hint={t("Execuções anteriores: rever o que aconteceu e retomar")} onClick={() => setHistory(true)} />
      </div>
        </>
      )}

      <div className="sidebar-foot">
        <UsageMini />
        {update.state === "ready" && (
          <button className="primary update-btn" onClick={() => void installUpdate()} title={t("A atualização já foi baixada")}>
            <RotateCw size={14} aria-hidden /> {t("Atualizar para v{version}", { version: update.version })}
          </button>
        )}
        {account?.configured && (
          <NavItem
            icon={UserRound}
            label={account.signedIn ? t("Conta do catálogo") : t("Entrar no catálogo")}
            hint={account.signedIn ? t("{email}: publica Ações no catálogo da comunidade", { email: account.email ?? "" }) : t("Entre ou crie uma conta para publicar Ações no catálogo da comunidade")}
            onClick={() => setAccount(true)}
          />
        )}
        <NavItem icon={Settings} label={t("Configurações")} hint={t("Fonte de IA (API key ou Claude Code) e modelo padrão")} onClick={() => setSettings(true)} />
        {version && (
          <button className="version" onClick={() => void checkUpdate()} title={t("Procurar atualizações")}>
            Malha {/^\d/.test(version) ? `v${version}` : version}
            {(update.state === "available" || update.state === "downloading") &&
              (update.state === "downloading"
                ? t(" · baixando v{version} {percent}%", { version: update.version, percent: update.percent })
                : t(" · baixando v{version}…", { version: update.version }))}
            {update.state === "error" && t(" · falha ao atualizar")}
          </button>
        )}
      </div>
    </nav>
  );
}
