import { Activity, Bot, Code2, GitPullRequest, LayoutPanelLeft, CornerDownLeft, FileCode, FolderKanban, FolderPlus, Globe, MessageSquarePlus, MessagesSquare, Search, Settings, ShieldCheck, SquareTerminal, type LucideIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { bridge } from "../lib/bridge";
import { t } from "../lib/i18n";
import { useProjects } from "../state/projects";
import { addProject, newSession } from "./Sessions";
import { useLayout } from "../state/layout";
import { useUi, type SessionTab } from "../state/ui";

// Ctrl+K: vai para qualquer tela, troca de projeto ou roda um comando, sem tirar a mão do teclado.

interface Command {
  id: string;
  label: string;
  hint?: string;
  group: string;
  icon: LucideIcon;
  run(): void;
}

const TABS: Array<{ tab: SessionTab; label: string; hint: string; icon: LucideIcon }> = [
  { tab: "chat", label: "Conversa", hint: "a sessão aberta", icon: MessagesSquare },
  { tab: "code", label: "Código", hint: "o que mudou nesta sessão", icon: FileCode },
  { tab: "editor", label: "Editor", hint: "VS Code com extensões do Open VSX", icon: Code2 },
  { tab: "terminal", label: "Terminal", hint: "comandos e o app do projeto", icon: SquareTerminal },
  { tab: "browser", label: "Navegador", hint: "o mesmo que o agente usa", icon: Globe },
  { tab: "security", label: "Segurança", hint: "SonarQube no código e ZAP no app", icon: ShieldCheck },
  { tab: "traffic", label: "Tráfego", hint: "reenviar, Fuzz e ideias de ataque no que o Navegador pediu", icon: Activity },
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
    // Do navegador embutido o atalho chega pelo processo principal.
    const off = bridge.ui.onPalette(() => setOpen((o) => !o));
    return () => {
      window.removeEventListener("keydown", onKey);
      off();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setIndex(0);
    requestAnimationFrame(() => input.current?.focus());
  }, [open]);

  const commands = useMemo<Command[]>(() => {
    const ui = useUi.getState();
    return [
      ...TABS.map((x) => ({ id: `t:${x.tab}`, label: t(x.label), hint: t(x.hint), group: t("Ir para"), icon: x.icon, run: () => ui.setSessionTab(x.tab) })),
      { id: "v:agents", label: t("Agentes"), hint: t("modelo, instruções e ferramentas"), group: t("Ir para"), icon: Bot, run: () => ui.setView("agents") },
      { id: "v:security", label: t("Segurança"), hint: t("configurar o SonarQube e o agente de segurança"), group: t("Ir para"), icon: ShieldCheck, run: () => ui.openSecurity(ui.securityPane) },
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
      { id: "c:session", label: t("Nova sessão"), hint: "Ctrl+T", group: t("Comandos"), icon: MessageSquarePlus, run: () => requestAnimationFrame(newSession) },
      {
        id: "c:review",
        label: t("Revisar branch ou PR"),
        hint: t("o Revisor comenta linha a linha"),
        group: t("Comandos"),
        icon: GitPullRequest,
        run: () => {
          ui.setView("team");
          ui.setReviewPick(true);
        },
      },
      { id: "c:project", label: t("Adicionar projeto"), hint: t("escolher a pasta"), group: t("Comandos"), icon: FolderPlus, run: () => void addProject() },
      { id: "c:layout", label: t("Layout"), hint: t("quais painéis aparecem e onde"), group: t("Comandos"), icon: LayoutPanelLeft, run: () => useLayout.getState().set({ menuOpen: true }) },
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
