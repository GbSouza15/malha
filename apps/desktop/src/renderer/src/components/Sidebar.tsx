import {
  Bot,
  ChartColumn,
  ClockArrowLeft,
  Cloud,
  FilePlus,
  FolderOpen,
  GitCompare,
  House,
  LayoutTemplate,
  RotateCw,
  Save,
  SaveAll,
  Settings,
  SlidersHorizontal,
  UserRound,
  Workflow,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { useEffect } from "react";
import { isSimulated } from "../lib/bridge";
import { t } from "../lib/i18n";
import { newDocument, openDocument, openRecentDocument, saveDocument } from "../lib/commands";
import { useAccount } from "../state/account";
import { useEditor } from "../state/editor";
import { useLibrary } from "../state/library";
import { useUi } from "../state/ui";
import { useUpdate } from "../state/update";
import { Logo } from "./icons";
import { UsageMini } from "./UsageView";

function NavItem({
  icon: Icon,
  label,
  hint,
  kbd,
  active,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  hint: string;
  kbd?: string;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button className={`nav-item${active ? " on" : ""}`} onClick={onClick} title={hint}>
      <Icon size={16} strokeWidth={1.9} aria-hidden />
      <span className="nav-label">{label}</span>
      {kbd && <kbd>{kbd}</kbd>}
    </button>
  );
}

const samePath = (a: string | null, b: string) => !!a && a.toLowerCase() === b.toLowerCase();

/** Os pipelines salvos ou abertos: um clique abre. Tirar da lista não apaga o arquivo. */
function MyPipelines() {
  const items = useLibrary((s) => s.items);
  const load = useLibrary((s) => s.load);
  const forget = useLibrary((s) => s.forget);
  const filePath = useEditor((s) => s.filePath);
  const dirty = useEditor((s) => s.dirty);

  useEffect(() => void load(), [load]);

  return (
    <div className="nav-group">
      <span className="section-label">{t("Meus pipelines")}</span>
      {items.length === 0 ? (
        <p className="nav-empty">{t("Os pipelines que você salvar ou abrir aparecem aqui.")}</p>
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
  const setCloud = useUi((s) => s.setCloud);
  const account = useAccount((s) => s.status);
  const version = useUpdate((s) => s.info?.version);
  const update = useUpdate((s) => s.status);
  const checkUpdate = useUpdate((s) => s.check);
  const installUpdate = useUpdate((s) => s.install);
  const view = useUi((s) => s.view);
  const setView = useUi((s) => s.setView);

  const fileName = filePath?.split(/[\\/]/).pop();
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
      </div>

      <div className="nav-group" aria-label={t("Áreas do app")}>
        <NavItem icon={House} label={t("Início")} hint={t("A tela de início: a cena do dia, o uso e os atalhos")} active={view === "home"} onClick={() => setView("home")} />
        <NavItem icon={Workflow} label={t("Pipelines")} hint={t("Monte fluxos de agentes no canvas e execute")} active={view === "pipelines"} onClick={() => setView("pipelines")} />
        <NavItem icon={Bot} label={t("Agentes")} hint={t("Crie agentes e converse com eles, usando a sua assinatura")} active={view === "agents"} onClick={() => setView("agents")} />
        <NavItem icon={GitCompare} label={t("Revisão")} hint={t("O que os agentes e o time mudaram no código, com quem fez cada trecho")} active={view === "review"} onClick={() => setView("review")} />
        <NavItem icon={Zap} label={t("Gatilhos")} hint={t("Pipelines que rodam sozinhos: por horário, arquivo ou webhook")} active={view === "triggers"} onClick={() => setView("triggers")} />
        <NavItem icon={ChartColumn} label={t("Uso")} hint={t("Limites do plano e consumo da semana e do mês")} active={view === "usage"} onClick={() => setView("usage")} />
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
      </div>

      <div className="nav-group">
        <span className="section-label">{t("Execuções")}</span>
        <NavItem icon={ClockArrowLeft} label={t("Histórico")} hint={t("Execuções anteriores: rever o que aconteceu e retomar")} onClick={() => setHistory(true)} />
        {account?.configured && (
          <NavItem
            icon={Cloud}
            label={t("Nuvem")}
            hint={account.signedIn ? t("Seus pipelines guardados na conta") : t("Entre na conta para usar a nuvem")}
            onClick={() => (account.signedIn ? setCloud(true) : setAccount(true))}
          />
        )}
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
            label={account.signedIn ? t("Conta · {plan}", { plan: account.plan?.name ?? "" }) : t("Entrar")}
            hint={account.signedIn ? t("{email} · plano {plan}", { email: account.email ?? "", plan: account.plan?.name ?? "" }) : t("Entrar ou criar conta")}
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
