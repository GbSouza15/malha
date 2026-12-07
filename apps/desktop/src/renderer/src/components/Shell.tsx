import { Bot, Check, House, LayoutPanelLeft, MessagesSquare, Settings } from "lucide-react";
import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import simbolo from "../assets/malha-simbolo.svg";
import { isSimulated } from "../lib/bridge";
import { t } from "../lib/i18n";
import { useChat } from "../state/chat";
import { clamp, LIMITS, useLayout, type LayoutPreset, type LayoutSizes } from "../state/layout";
import { useProjects } from "../state/projects";
import { useUi } from "../state/ui";

// A moldura da janela: a barra de título (com o botão Layout), o trilho de ícones à esquerda e as divisórias que
// redimensionam os painéis.

/** A barra de título: o símbolo, onde você está e o botão Layout. A barra arrasta a janela; os controles do
 *  Windows (minimizar, maximizar, fechar) ficam no canto direito, desenhados pelo sistema. */
export function TitleBar() {
  const project = useProjects((s) => s.list.find((p) => p.id === s.currentId) ?? null);
  const current = useChat((s) => s.current);
  const busy = useChat((s) => s.busy);
  const view = useUi((s) => s.view);
  return (
    <header className={`titlebar${isSimulated ? "" : " native"}`}>
      <img className="tb-mark" src={simbolo} alt="" width={18} height={18} draggable={false} />
      <span className="tb-brand">Malha</span>
      {isSimulated && <span className="chip tb-chip">{t("simulado")}</span>}
      <span className="tb-where">
        {view !== "team" ? (
          <>
            <span className="tb-sep">/</span>
            <span className="tb-session">{view === "agents" ? t("Agentes") : t("Início")}</span>
          </>
        ) : (
          project && (
            <>
              <span className="tb-sep">/</span>
              <span className="tb-project">{project.name}</span>
              <span className="tb-sep">/</span>
              <span className="tb-session">{current?.title ?? t("Nova sessão")}</span>
            </>
          )
        )}
      </span>
      {busy && view === "team" && (
        <span className="tb-live">
          <span className="live-dot" aria-hidden /> {t("trabalhando")}
        </span>
      )}
      <span className="tb-fill" />
      <LayoutButton />
    </header>
  );
}

const PRESET_LABEL: Record<LayoutPreset, { label: () => string; hint: () => string }> = {
  balanced: {
    label: () => t("Equilibrado"),
    hint: () => t("sessões, conversa, código e o fio do time"),
  },
  chat: {
    label: () => t("Conversa"),
    hint: () => t("a conversa larga, sem o fio"),
  },
  code: {
    label: () => t("Código"),
    hint: () => t("mais espaço para o código; sessões escondidas"),
  },
};

function LayoutButton() {
  const open = useLayout((s) => s.menuOpen);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = () => useLayout.getState().set({ menuOpen: false });
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div className="tb-layout" ref={ref}>
      <button
        className={`tb-btn${open ? " on" : ""}`}
        onClick={() => useLayout.getState().set({ menuOpen: !open })}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={t("Escolher quais painéis aparecem e onde")}
      >
        <LayoutPanelLeft size={14} aria-hidden /> {t("Layout")}
      </button>
      {open && <LayoutMenu />}
    </div>
  );
}

function Toggle({ on, label, onChange }: { on: boolean; label: string; onChange(on: boolean): void }) {
  return (
    <button className={`lm-row${on ? " on" : ""}`} role="menuitemcheckbox" aria-checked={on} onClick={() => onChange(!on)}>
      <span className="lm-box" aria-hidden>
        {on && <Check size={11} strokeWidth={2.6} />}
      </span>
      {label}
    </button>
  );
}

function LayoutMenu() {
  const s = useLayout();
  return (
    <div className="layout-menu" role="dialog" aria-label={t("Layout")}>
      <span className="lm-label">{t("Arranjos")}</span>
      <div className="lm-presets">
        {(Object.keys(PRESET_LABEL) as LayoutPreset[]).map((p) => (
          <button key={p} className={`lm-preset${s.preset === p ? " on" : ""}`} onClick={() => s.apply(p)} title={PRESET_LABEL[p].hint()}>
            <PresetSketch preset={p} />
            {PRESET_LABEL[p].label()}
          </button>
        ))}
      </div>
      <span className="lm-label">{t("Painéis")}</span>
      <Toggle on={s.showSide} label={t("Sessões")} onChange={(v) => s.set({ showSide: v })} />
      <Toggle on={s.showChat} label={t("Conversa")} onChange={(v) => s.set({ showChat: v })} />
      <Toggle on={s.showFio} label={t("Fio do time")} onChange={(v) => s.set({ showFio: v })} />
      <span className="lm-label">{t("Conversa")}</span>
      <div className="lm-seg" role="radiogroup" aria-label={t("Lado da conversa")}>
        <button role="radio" aria-checked={!s.chatRight} className={!s.chatRight ? "on" : ""} onClick={() => s.set({ chatRight: false })}>
          {t("À esquerda")}
        </button>
        <button role="radio" aria-checked={s.chatRight} className={s.chatRight ? "on" : ""} onClick={() => s.set({ chatRight: true })}>
          {t("À direita")}
        </button>
      </div>
      <p className="lm-hint">{t("Arraste as divisórias para redimensionar.")}</p>
    </div>
  );
}

/** Um desenho pequeno do arranjo: colunas e o fio embaixo. */
function PresetSketch({ preset }: { preset: LayoutPreset }) {
  const cols: Array<[number, number]> =
    preset === "code"
      ? [
          [0, 8],
          [8, 28],
        ]
      : preset === "chat"
        ? [
            [0, 7],
            [7, 22],
            [22, 28],
          ]
        : [
            [0, 6],
            [6, 14],
            [14, 28],
          ];
  const fio = preset !== "chat";
  return (
    <svg className="lm-sketch" viewBox="0 0 28 18" aria-hidden>
      {cols.map(([a, b], i) => (
        <rect key={i} x={a + 0.5} y={0.5} width={b - a - 1} height={fio && i === cols.length - 1 ? 11 : 17} rx={1} />
      ))}
      {fio && <rect x={cols.at(-1)![0] + 0.5} y={12.5} width={cols.at(-1)![1] - cols.at(-1)![0] - 1} height={5} rx={1} />}
    </svg>
  );
}

/** O trilho de ícones: Início, Sessões, Agentes e, embaixo, Configurações. Clicar em Sessões estando nelas esconde a lista. */
export function IconRail() {
  const view = useUi((s) => s.view);
  const showSide = useLayout((s) => s.showSide);
  const sessions = () => {
    if (view !== "team") {
      useUi.getState().setView("team");
      if (!showSide) useLayout.getState().set({ showSide: true });
    } else useLayout.getState().set({ showSide: !showSide });
  };
  return (
    <nav className="icon-rail" aria-label={t("Menu")}>
      <RailButton icon={<House size={17} strokeWidth={1.8} />} label={t("Início")} on={view === "home"} onClick={() => useUi.getState().setView("home")} title={t("Início: um pedido novo, o que precisa de você e os projetos")} />
      <RailButton
        icon={<MessagesSquare size={17} strokeWidth={1.8} />}
        label={t("Sessões")}
        on={view === "team"}
        onClick={sessions}
        title={view === "team" ? (showSide ? t("Esconder a lista de sessões") : t("Mostrar a lista de sessões")) : t("Sessões")}
      />
      <RailButton
        icon={<Bot size={17} strokeWidth={1.8} />}
        label={t("Agentes")}
        on={view === "agents"}
        onClick={() => useUi.getState().setView(view === "agents" ? "team" : "agents")}
        title={t("Criar e configurar agentes: modelo, instruções e ferramentas")}
      />
      <span className="rail-fill" />
      <RailButton icon={<Settings size={17} strokeWidth={1.8} />} label={t("Configurações")} onClick={() => useUi.getState().setSettings(true)} title={t("Fonte de IA, modelo, tema e idioma")} />
    </nav>
  );
}

function RailButton({ icon, label, on, onClick, title }: { icon: ReactNode; label: string; on?: boolean; onClick(): void; title: string }) {
  return (
    <button className={`rail-btn${on ? " on" : ""}`} onClick={onClick} title={title} aria-label={label} aria-current={on ? "page" : undefined}>
      {icon}
    </button>
  );
}

/**
 * Uma divisória arrastável. `axis` "x" muda uma largura; "y", uma altura. `invert` quando o painel fica do outro lado
 * (a conversa à direita, o fio embaixo): arrastar para a esquerda/para cima aumenta. Setas do teclado também mexem.
 */
export function Splitter({ axis, size, invert, label }: { axis: "x" | "y"; size: keyof LayoutSizes; invert?: boolean; label: string }) {
  const value = useLayout((s) => s[size]);
  const sign = invert ? -1 : 1;
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const start = axis === "x" ? e.clientX : e.clientY;
    const from = useLayout.getState()[size];
    let last = from;
    useLayout.setState({ dragging: true });
    document.body.classList.add(axis === "x" ? "resizing-x" : "resizing-y");
    const move = (ev: PointerEvent) => {
      last = clamp(size, from + ((axis === "x" ? ev.clientX : ev.clientY) - start) * sign);
      useLayout.setState({ [size]: last } as Partial<LayoutSizes>);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      document.body.classList.remove("resizing-x", "resizing-y");
      useLayout.setState({ dragging: false });
      if (last !== from) useLayout.getState().set({ [size]: last } as Partial<LayoutSizes>);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const keys: Record<string, number> = axis === "x" ? { ArrowLeft: -1, ArrowRight: 1 } : { ArrowUp: -1, ArrowDown: 1 };
    const dir = keys[e.key];
    if (!dir) return;
    e.preventDefault();
    useLayout.getState().setSize(size, value + dir * sign * (e.shiftKey ? 64 : 16));
  };
  return (
    <div
      className={`splitter splitter-${axis}`}
      role="separator"
      tabIndex={0}
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={LIMITS[size][0]}
      aria-valuemax={LIMITS[size][1]}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={() =>
        useLayout.getState().set({
          [size]: { sideW: 248, chatW: 420, fioH: 150 }[size],
        } as Partial<LayoutSizes>)
      }
      title={t("Arraste para redimensionar; dois cliques voltam ao tamanho padrão")}
    />
  );
}
