import { Bot, ChartColumn, ClockArrowLeft, CornerDownLeft, FilePlus, FolderKanban, FolderOpen, GitCompare, Globe, House, LayoutTemplate, Mail, MessagesSquare, Milestone, Plug, Search, Send, Settings, Smartphone, Store, Ticket, Workflow, Zap, type LucideIcon, Columns2, MessageSquarePlus } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { newDocument, openDocument } from "../lib/commands";
import { t } from "../lib/i18n";
import { useProjects } from "../state/projects";
import { newSession } from "./Sessions";
import { useUi, type AppView } from "../state/ui";

// Ctrl+K: vai para qualquer tela, troca de projeto ou roda um comando, sem tirar a mão do teclado.

interface Command {
  id: string;
  label: string;
  hint?: string;
  group: string;
  icon: LucideIcon;
  run(): void;
}

const VIEWS: Array<{ view: AppView; label: string; hint: string; icon: LucideIcon }> = [
  { view: "home", label: "Início", hint: "a cena do dia e os atalhos", icon: House },
  { view: "team", label: "Conversa", hint: "peça ao time do projeto", icon: MessagesSquare },
  { view: "projects", label: "Projetos", hint: "pastas, memória e agentes de cada app", icon: FolderKanban },
  { view: "agents", label: "Agentes", hint: "crie e converse com agentes", icon: Bot },
  { view: "store", label: "Loja", hint: "conectores, ferramentas e Ações", icon: Store },
  { view: "actions", label: "Ações", hint: "mandar mensagem, avisar, postar", icon: Send },
  { view: "phone", label: "Celular", hint: "o time pelo Telegram", icon: Smartphone },
  { view: "usage", label: "Uso", hint: "limites e consumo", icon: ChartColumn },
  { view: "review", label: "Revisão", hint: "o que mudou no código", icon: GitCompare },
  { view: "pipelines", label: "Pipelines", hint: "o canvas", icon: Workflow },
  { view: "triggers", label: "Gatilhos", hint: "pipelines que rodam sozinhos", icon: Zap },
  { view: "tickets", label: "Tickets", hint: "issues do GitHub viram PR", icon: Ticket },
  { view: "tools", label: "Ferramentas", hint: "servidores MCP", icon: Plug },
  { view: "timeline", label: "Linha do tempo", hint: "tudo o que aconteceu", icon: Milestone },
];

const plain = (x: string) => x.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Todas as palavras da busca aparecem, em qualquer ordem; começo de palavra vale mais. */
function score(c: Command, words: string[]): number {
  if (!words.length) return 1;
  const label = plain(c.label);
  const all = `${label} ${plain(c.hint ?? "")} ${plain(c.group)}`;
  let s = 0;
  for (const w of words) {
    if (!all.includes(w)) return 0;
    s += label.startsWith(w) ? 4 : new RegExp(`(^|\\s)${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(all) ? 2 : 1;
  }
  return s;
}

export function CommandPalette() {
  const open = useUi((s) => s.paletteOpen);
  const setOpen = (v: boolean | ((o: boolean) => boolean)) => useUi.setState((s) => ({ paletteOpen: typeof v === "function" ? v(s.paletteOpen) : v }));
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const projects = useProjects((s) => s.list);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setIndex(0);
    requestAnimationFrame(() => input.current?.focus());
  }, [open]);

  const commands = useMemo<Command[]>(() => {
    const ui = useUi.getState();
    const go = (view: AppView) => () => ui.setView(view);
    return [
      ...VIEWS.map((v) => ({ id: `v:${v.view}`, label: t(v.label), hint: t(v.hint), group: t("Ir para"), icon: v.icon, run: go(v.view) })),
      ...projects.map((p) => ({
        id: `p:${p.id}`,
        label: p.name,
        hint: p.repo,
        group: t("Projetos"),
        icon: FolderKanban,
        run: () => {
          useProjects.getState().select(p.id);
          ui.setView("team");
        },
      })),
      { id: "c:session", label: t("Nova sessão"), hint: "Ctrl+T", group: t("Comandos"), icon: MessageSquarePlus, run: () => (ui.setView("team"), requestAnimationFrame(newSession)) },
      { id: "c:split", label: t("Dividir a tela"), hint: t("a conversa e o terminal lado a lado"), group: t("Comandos"), icon: Columns2, run: () => (ui.setView("team"), ui.setSessionTab("terminal", true)) },
      { id: "c:browser", label: t("Abrir o navegador"), hint: t("ao lado da conversa"), group: t("Comandos"), icon: Globe, run: () => (ui.setBrowserOpen(true), ui.setView("team")) },
      { id: "c:email", label: t("Configurar o e-mail"), hint: t("Loja → E-mail"), group: t("Comandos"), icon: Mail, run: go("store") },
      { id: "c:new", label: t("Novo pipeline"), group: t("Comandos"), icon: FilePlus, run: () => (newDocument(), ui.setView("pipelines")) },
      { id: "c:open", label: t("Abrir pipeline…"), group: t("Comandos"), icon: FolderOpen, run: () => void openDocument() },
      { id: "c:templates", label: t("Modelos prontos"), group: t("Comandos"), icon: LayoutTemplate, run: () => (ui.setView("pipelines"), ui.setTemplates(true)) },
      { id: "c:history", label: t("Histórico de execuções"), group: t("Comandos"), icon: ClockArrowLeft, run: () => ui.setHistory(true) },
      { id: "c:settings", label: t("Configurações"), hint: t("fonte de IA, provedor, modelo"), group: t("Comandos"), icon: Settings, run: () => ui.setSettings(true) },
    ];
  }, [projects]);

  const words = plain(query.trim()).split(/\s+/).filter(Boolean);
  const shown = commands
    .map((c, i) => ({ c, s: score(c, words), i }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, 40)
    .map((x) => x.c);
  const at = Math.min(index, Math.max(0, shown.length - 1));

  useEffect(() => {
    listRef.current?.querySelector(`[data-i="${at}"]`)?.scrollIntoView({ block: "nearest" });
  }, [at]);

  if (!open) return null;
  const run = (c: Command | undefined) => {
    if (!c) return;
    setOpen(false);
    c.run();
  };
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setIndex((at + 1) % Math.max(1, shown.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIndex((at - 1 + shown.length) % Math.max(1, shown.length));
    } else if (e.key === "Enter") {
      e.preventDefault();
      run(shown[at]);
    }
  };

  let lastGroup = "";
  return (
    <div className="modal-backdrop palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="palette" role="dialog" aria-modal="true" aria-label={t("Comandos")} onKeyDown={onKey}>
        <label className="palette-input">
          <Search size={15} aria-hidden />
          <input
            ref={input}
            value={query}
            onChange={(e) => (setQuery(e.target.value), setIndex(0))}
            placeholder={t("Ir para uma tela, um projeto ou um comando…")}
            aria-label={t("Procurar comando")}
            aria-controls="palette-list"
            aria-activedescendant={shown[at] ? `palette-${shown[at].id}` : undefined}
            spellCheck={false}
          />
          <kbd>Esc</kbd>
        </label>
        <ul id="palette-list" className="palette-list" role="listbox" ref={listRef}>
          {shown.map((c, i) => {
            const head = c.group !== lastGroup && !words.length ? c.group : null;
            lastGroup = c.group;
            const Icon = c.icon;
            return (
              <li key={c.id} role="presentation">
                {head && <span className="palette-group">{head}</span>}
                <button
                  id={`palette-${c.id}`}
                  data-i={i}
                  role="option"
                  aria-selected={i === at}
                  className={i === at ? "on" : ""}
                  onMouseMove={() => i !== at && setIndex(i)}
                  onClick={() => run(c)}
                  tabIndex={-1}
                >
                  <Icon size={15} aria-hidden />
                  <span className="palette-label">{c.label}</span>
                  {c.hint && <span className="palette-hint">{c.hint}</span>}
                  {i === at && <CornerDownLeft size={13} className="palette-enter" aria-hidden />}
                </button>
              </li>
            );
          })}
          {shown.length === 0 && <li className="palette-empty">{t("Nada com esse nome.")}</li>}
        </ul>
        <div className="palette-foot">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> {t("escolher")}
          </span>
          <span>
            <kbd>Enter</kbd> {t("abrir")}
          </span>
          <span>
            <kbd>Ctrl K</kbd> {t("abre e fecha")}
          </span>
        </div>
      </div>
    </div>
  );
}
