import { ExternalLink, Play, Send, Square, SquareTerminal, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Project, ProcInfo } from "../../../shared/api";
import { fenceExternal } from "../../../shared/tickets";
import { bridge } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { t } from "../lib/i18n";
import { useConsole } from "../state/console";
import { useUi } from "../state/ui";

// O app do projeto rodando (com o endereço e os logs) e um terminal simples na pasta do projeto, dentro da Conversa.
// Dá para mandar o que apareceu ali para quem conversa com você.

export type ConsoleTab = "app" | "terminal";

const SEND_LINES = 80;

function Log({ proc }: { proc: ProcInfo }) {
  const ref = useRef<HTMLPreElement>(null);
  const shown = proc.lines.slice(-400);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [shown.length, proc.id]);
  return (
    <pre ref={ref} className="console-log" aria-live="off">
      {shown.length ? shown.join("\n") : proc.running ? t("esperando a primeira linha…") : t("(sem saída)")}
    </pre>
  );
}

function stateText(p: ProcInfo): string {
  if (p.running) return t("rodando");
  return p.exitCode === 0 ? t("terminou") : t("parou (código {code})", { code: p.exitCode ?? "?" });
}

export function ProjectConsole({
  project,
  tab,
  setTab,
  onClose,
  lead,
  ask,
  busy,
  pane,
}: {
  project: Project;
  tab: ConsoleTab;
  setTab(tab: ConsoleTab): void;
  onClose(): void;
  /** Quem conversa com você (para "mandar para"). */
  lead: string;
  ask: (text: string) => void;
  busy: boolean;
  /** Numa aba da sessão: ocupa a área toda e as abas da sessão fazem o papel das do console. */
  pane?: boolean;
}) {
  const procs = useConsole((s) => s.procs);
  const notify = useUi((s) => s.notify);
  const [appCommand, setAppCommand] = useState<string | null | undefined>(undefined);
  const [command, setCommand] = useState("");
  const [picked, setPicked] = useState<string | null>(null);

  useEffect(() => {
    void useConsole.getState().load(project.id);
    let alive = true;
    bridge.console
      .appCommand(project.id)
      .then((c) => alive && setAppCommand(c))
      .catch(() => alive && setAppCommand(null));
    return () => {
      alive = false;
    };
  }, [project.id, project.repo]);

  const mine = useMemo(() => Object.values(procs).filter((p) => p.projectId === project.id).sort((a, b) => a.startedAt.localeCompare(b.startedAt)), [procs, project.id]);
  const app = [...mine].reverse().find((p) => p.kind === "app");
  const cmds = mine.filter((p) => p.kind === "cmd");
  const cmd = cmds.find((p) => p.id === picked) ?? cmds.at(-1);

  const sendOut = (p: ProcInfo) => {
    const lines = p.lines.slice(-SEND_LINES).join("\n");
    const head = p.kind === "app" ? t("O app do projeto mostrou isto ao rodar ({command}). Veja o que está errado e corrija:", { command: p.command }) : t("O comando {command} mostrou isto. Veja o que está errado e corrija:", { command: p.command });
    ask(`${head}\n${fenceExternal("saida", lines)}`);
  };
  const runCommand = async () => {
    const v = command.trim();
    if (!v) return;
    const p = await useConsole.getState().run(project.id, v);
    if (p) {
      setCommand("");
      setPicked(p.id);
    }
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void runCommand();
    }
  };
  const open = (p: ProcInfo) => void bridge.console.openUrl(p.id).catch((err) => notify({ kind: "error", text: errorText(err) }));
  const sendTitle = busy ? t("Espere o pedido em andamento terminar") : t("Manda as últimas {n} linhas para {name}", { n: SEND_LINES, name: lead });

  return (
    <section className={`console${pane ? " is-pane" : ""}`} aria-label={t("Console do projeto")}>
      <div className="console-tabs" role="tablist" hidden={pane}>
        <button role="tab" aria-selected={tab === "app"} className={tab === "app" ? "on" : undefined} onClick={() => setTab("app")}>
          <Play size={12} aria-hidden /> {t("App")}
          {app?.running && <span className="live-dot" aria-hidden />}
        </button>
        <button role="tab" aria-selected={tab === "terminal"} className={tab === "terminal" ? "on" : undefined} onClick={() => setTab("terminal")}>
          <SquareTerminal size={12} aria-hidden /> {t("Terminal")}
          {cmds.some((p) => p.running) && <span className="live-dot" aria-hidden />}
        </button>
        <span className="spacer" />
        <button className="icon-btn" onClick={onClose} aria-label={t("Fechar o console")} title={t("Fechar o console (o que está rodando continua)")}>
          <X size={14} />
        </button>
      </div>

      {tab === "app" ? (
        <div className="console-body">
          <div className="console-bar">
            {app?.running ? (
              <>
                <span className="console-state">
                  <span className="live-dot" aria-hidden /> {t("rodando")} <code>{app.command}</code>
                </span>
                {app.url && (
                  <button className="link-btn" onClick={() => open(app)} title={t("Abrir no navegador")}>
                    <ExternalLink size={12} aria-hidden /> {app.url}
                  </button>
                )}
                <span className="spacer" />
                <button className="link-btn" disabled={busy || !app.lines.length} onClick={() => sendOut(app)} title={sendTitle}>
                  <Send size={12} aria-hidden /> {t("Mandar para {name}", { name: lead })}
                </button>
                <button className="danger" onClick={() => void useConsole.getState().stop(app.id)}>
                  <Square size={11} fill="currentColor" aria-hidden /> {t("Parar")}
                </button>
              </>
            ) : appCommand === undefined ? null : appCommand ? (
              <>
                <span className="muted">
                  {app ? `${stateText(app)} · ` : ""}
                  {t("Roda o app do projeto com")} <code>{appCommand}</code>
                </span>
                <span className="spacer" />
                {app && app.lines.length > 0 && (
                  <button className="link-btn" disabled={busy} onClick={() => sendOut(app)} title={sendTitle}>
                    <Send size={12} aria-hidden /> {t("Mandar para {name}", { name: lead })}
                  </button>
                )}
                <button className="primary" onClick={() => void useConsole.getState().startApp(project.id)}>
                  <Play size={12} aria-hidden /> {t("Rodar o app")}
                </button>
              </>
            ) : (
              <span className="muted">{t("Não achei como rodar este app (um script dev, start, serve ou preview). Use o Terminal.")}</span>
            )}
          </div>
          {app && <Log proc={app} />}
        </div>
      ) : (
        <div className="console-body">
          <div className="console-bar">
            {cmds.length > 1 && (
              <select value={cmd?.id ?? ""} onChange={(e) => setPicked(e.target.value)} aria-label={t("Comando")}>
                {cmds.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.command} · {stateText(p)}
                  </option>
                ))}
              </select>
            )}
            {cmd && cmds.length === 1 && (
              <span className="console-state">
                {cmd.running && <span className="live-dot" aria-hidden />} <code>{cmd.command}</code> · {stateText(cmd)}
              </span>
            )}
            <span className="spacer" />
            {cmd && cmd.lines.length > 0 && (
              <button className="link-btn" disabled={busy} onClick={() => sendOut(cmd)} title={sendTitle}>
                <Send size={12} aria-hidden /> {t("Mandar para {name}", { name: lead })}
              </button>
            )}
            {cmd?.running && (
              <button className="danger" onClick={() => void useConsole.getState().stop(cmd.id)}>
                <Square size={11} fill="currentColor" aria-hidden /> {t("Parar")}
              </button>
            )}
          </div>
          {cmd && <Log proc={cmd} />}
          <div className="console-input">
            <span aria-hidden>›</span>
            <input
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              onKeyDown={onKey}
              placeholder={t("Um comando na pasta do projeto (ex.: git status, npm install) · Enter roda")}
              aria-label={t("Comando")}
              spellCheck={false}
            />
          </div>
        </div>
      )}
    </section>
  );
}
