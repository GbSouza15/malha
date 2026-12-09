import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { Bot, ChevronDown, GitBranch, GitMerge, Plus, Send, SquareTerminal, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CliAgentId, Project, PtyInfo } from "../../../shared/api";
import { fenceExternal } from "../../../shared/fence";
import { bridge } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { t } from "../lib/i18n";
import { loadPref, savePref } from "../lib/prefs";
import { usePty } from "../state/pty";
import { useUi } from "../state/ui";

// Terminais de verdade na sessão: o seu PowerShell e os agentes de linha de comando (Claude Code, Codex, Gemini,
// Aider), cada um no seu terminal e, se quiser, na sua própria cópia do projeto (worktree, numa branch malha/…).

const SEND_LINES = 80;
/** As telas de terminal abertas (para "mandar para" ler o que está na tela). */
const terms = new Map<string, Terminal>();

function themeOf(el: HTMLElement) {
  const css = getComputedStyle(el);
  const v = (name: string, dflt: string) => css.getPropertyValue(name).trim() || dflt;
  return {
    background: v("--canvas", "#0a0a0f"),
    foreground: v("--text", "#ededf2"),
    cursor: v("--accent", "#ffab60"),
    selectionBackground: "rgba(255, 171, 96, 0.3)",
  };
}

function XtermView({ id }: { id: string }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const term = new Terminal({
      fontFamily: getComputedStyle(el).getPropertyValue("--mono").trim() || "Consolas, monospace",
      fontSize: 12.5,
      lineHeight: 1.15,
      cursorBlink: true,
      scrollback: 5000,
      theme: themeOf(el),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    terms.set(id, term);
    // Ctrl+C com texto selecionado copia (sem seleção, vai ao programa, como num terminal comum).
    term.attachCustomKeyEventHandler((e) => {
      if (e.type === "keydown" && e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === "c" && term.hasSelection()) {
        void navigator.clipboard.writeText(term.getSelection()).catch(() => undefined);
        term.clearSelection();
        return false;
      }
      // Ctrl+K fica para a paleta do Malha: o terminal não engole a tecla.
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") return false;
      return true;
    });
    // O que já tinha saído vem primeiro; o que chega antes disso já está nele (os eventos vêm em ordem).
    let ready = false;
    let alive = true;
    const off = bridge.pty.onData((e) => {
      if (e.id === id && ready) term.write(e.data);
    });
    void bridge.pty
      .attach(id)
      .then((backlog) => {
        if (!alive) return;
        term.write(backlog);
        ready = true;
      })
      .catch(() => (ready = true));
    const input = term.onData((d) => void bridge.pty.write(id, d).catch(() => undefined));
    let frame = 0;
    const refit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!el.clientWidth || !el.clientHeight) return;
        try {
          fit.fit();
          void bridge.pty.resize(id, term.cols, term.rows).catch(() => undefined);
        } catch {
          // fora da tela
        }
      });
    };
    refit();
    const ro = new ResizeObserver(refit);
    ro.observe(el);
    term.focus();
    return () => {
      alive = false;
      cancelAnimationFrame(frame);
      ro.disconnect();
      off();
      input.dispose();
      terms.delete(id);
      term.dispose();
    };
  }, [id]);
  return <div className="xterm-host" ref={host} />;
}

/** As últimas linhas que o terminal mostra (sem as vazias do fim). */
function lastLines(id: string, n: number): string {
  const term = terms.get(id);
  if (!term) return "";
  const b = term.buffer.active;
  const out: string[] = [];
  for (let i = Math.max(0, b.length - n * 3); i < b.length; i++) out.push(b.getLine(i)?.translateToString(true) ?? "");
  while (out.length && !out.at(-1)!.trim()) out.pop();
  return out.slice(-n).join("\n");
}

function stateOf(p: PtyInfo): string {
  if (!p.running) return p.exitCode === 0 || p.exitCode === null ? t("terminou") : t("parou (código {code})", { code: p.exitCode });
  if (!p.agent) return t("aberto");
  return p.busy ? t("trabalhando") : t("parado · talvez esperando você");
}

export function Terminals({ project, git, lead, ask, busy }: { project: Project; git: boolean; lead: string; ask: (text: string) => void; busy: boolean }) {
  const byId = usePty((s) => s.byId);
  const agents = usePty((s) => s.agents);
  const selected = usePty((s) => s.selected[project.id]);
  const notify = useUi((s) => s.notify);
  const [menu, setMenu] = useState(false);
  const [isolate, setIsolate] = useState(() => loadPref("malha.ptyWorktree") !== "0");
  const [working, setWorking] = useState(false);

  useEffect(() => {
    void usePty.getState().load(project.id);
    void usePty.getState().loadAgents();
  }, [project.id]);

  const mine = useMemo(() => Object.values(byId).filter((p) => p.projectId === project.id).sort((a, b) => a.startedAt.localeCompare(b.startedAt)), [byId, project.id]);
  const cur = mine.find((p) => p.id === selected) ?? mine.at(-1);
  const fail = (err: unknown) => notify({ kind: "error", text: errorText(err) });
  const open = (agent: CliAgentId | null) => {
    setMenu(false);
    void usePty.getState().create(project.id, agent, agent !== null && git && isolate, { cols: 100, rows: 30 });
  };
  const close = (p: PtyInfo) => {
    if (p.running && p.agent && !window.confirm(t("Parar o {name}? O que ele está fazendo agora é interrompido.", { name: p.title }))) return;
    void bridge.pty.close(p.id).catch(fail);
  };
  const integrate = async (p: PtyInfo) => {
    if (!window.confirm(t("Levar o que o {name} fez (branch \"{branch}\") para o seu projeto?\n\nVira um merge na branch atual e a cópia é apagada.", { name: p.title, branch: p.branch ?? "" }))) return;
    setWorking(true);
    try {
      const r = await bridge.pty.integrate(p.id);
      notify(r.ok ? { kind: "info", text: t("Integrado em {into}.", { into: r.into }) } : { kind: "error", text: t("Não deu para integrar: {why}", { why: r.message }) });
    } catch (err) {
      fail(err);
    } finally {
      setWorking(false);
    }
  };
  const discard = async (p: PtyInfo) => {
    if (!window.confirm(t("Jogar fora a cópia do {name} (branch \"{branch}\") e tudo o que ele fez nela?", { name: p.title, branch: p.branch ?? "" }))) return;
    setWorking(true);
    await bridge.pty
      .discard(p.id)
      .catch(fail)
      .finally(() => setWorking(false));
  };
  const sendOut = (p: PtyInfo) => {
    const lines = lastLines(p.id, SEND_LINES);
    if (!lines.trim()) return;
    ask(`${t("O terminal ({name}) mostrou isto. Veja o que está errado e corrija:", { name: p.title })}\n${fenceExternal("saida", lines)}`);
  };

  const agentMenu = (
    <div className="pty-menu" role="menu">
      {(agents ?? []).map((a) => (
        <button key={a.id} role="menuitem" disabled={!a.found} onClick={() => open(a.id)} title={a.found ? undefined : t("Não achei o {name} no PATH: instale e abra o Malha de novo", { name: a.name })}>
          <Bot size={13} aria-hidden /> {a.name}
          {!a.found && <span className="muted">{t("não instalado")}</span>}
        </button>
      ))}
      {git && (
        <label className="pty-menu-opt">
          <input
            type="checkbox"
            checked={isolate}
            onChange={(e) => {
              setIsolate(e.target.checked);
              savePref("malha.ptyWorktree", e.target.checked ? "1" : "0");
            }}
          />
          {t("Cada agente na própria cópia (worktree)")}
        </label>
      )}
    </div>
  );

  return (
    <div className="pty">
      <div className="pty-tabs" role="tablist" aria-label={t("Terminais")}>
        {mine.map((p) => (
          <div key={p.id} role="tab" aria-selected={p.id === cur?.id} className={`pty-tab${p.id === cur?.id ? " on" : ""}`}>
            <button className="pty-tab-name" onClick={() => usePty.getState().select(project.id, p.id)} title={`${p.title} · ${stateOf(p)}${p.branch ? ` · ${p.branch}` : ""}`}>
              {p.agent ? <Bot size={12} aria-hidden /> : <SquareTerminal size={12} aria-hidden />}
              {p.title}
              {p.running && <span className={`pty-dot${p.busy ? " busy" : ""}`} aria-hidden />}
            </button>
            <button className="icon-btn" onClick={() => close(p)} title={p.branch && !p.running ? t("Use Integrar ou Descartar") : t("Fechar")} aria-label={t("Fechar {name}", { name: p.title })} disabled={!!p.branch && !p.running}>
              <X size={12} />
            </button>
          </div>
        ))}
        <button className="icon-btn" onClick={() => open(null)} title={t("Abrir um terminal (PowerShell)")} aria-label={t("Novo terminal")}>
          <Plus size={14} />
        </button>
        <div className="pty-agent-pick">
          <button className="link-btn" onClick={() => setMenu((m) => !m)} aria-expanded={menu} aria-haspopup="menu">
            <Bot size={13} aria-hidden /> {t("Agente")} <ChevronDown size={12} aria-hidden />
          </button>
          {menu && agentMenu}
        </div>
      </div>

      {cur ? (
        <>
          <div className="pty-bar">
            <span className="muted">
              {stateOf(cur)}
              {cur.branch && (
                <>
                  {" · "}
                  <GitBranch size={12} aria-hidden /> <code>{cur.branch}</code>
                </>
              )}
            </span>
            <span className="spacer" />
            <button className="link-btn" disabled={busy} onClick={() => sendOut(cur)} title={busy ? t("Espere o pedido em andamento terminar") : t("Manda as últimas {n} linhas para {name}", { n: SEND_LINES, name: lead })}>
              <Send size={12} aria-hidden /> {t("Mandar para {name}", { name: lead })}
            </button>
            {cur.branch && !cur.running && (
              <>
                <button className="primary" disabled={working} onClick={() => void integrate(cur)}>
                  <GitMerge size={12} aria-hidden /> {t("Integrar ao projeto")}
                </button>
                <button className="danger" disabled={working} onClick={() => void discard(cur)}>
                  <Trash2 size={12} aria-hidden /> {t("Descartar a cópia")}
                </button>
              </>
            )}
          </div>
          <XtermView key={cur.id} id={cur.id} />
        </>
      ) : (
        <div className="pty-empty">
          <SquareTerminal size={22} aria-hidden />
          <strong>{t("Terminal na pasta do projeto")}</strong>
          <p className="muted">{t("Um PowerShell de verdade, ou um agente de linha de comando no seu terminal. Com a cópia própria, cada agente trabalha numa branch separada e você decide depois se leva para o projeto.")}</p>
          <div className="row">
            <button className="primary" onClick={() => open(null)}>
              <SquareTerminal size={13} aria-hidden /> {t("Abrir um terminal")}
            </button>
            {(agents ?? [])
              .filter((a) => a.found)
              .map((a) => (
                <button key={a.id} onClick={() => open(a.id)}>
                  <Bot size={13} aria-hidden /> {a.name}
                </button>
              ))}
          </div>
          {git && (
            <label className="pty-menu-opt">
              <input
                type="checkbox"
                checked={isolate}
                onChange={(e) => {
                  setIsolate(e.target.checked);
                  savePref("malha.ptyWorktree", e.target.checked ? "1" : "0");
                }}
              />
              {t("Cada agente na própria cópia (worktree)")}
            </label>
          )}
        </div>
      )}
    </div>
  );
}
