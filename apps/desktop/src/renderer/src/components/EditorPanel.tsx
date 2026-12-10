import { Blocks, Check, Code2, Download, ExternalLink, ShieldAlert, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { EditorPack, EditorState, Project } from "../../../shared/api";
import { bridge, isSimulated } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { t } from "../lib/i18n";
import { useChat } from "../state/chat";
import { useLayout } from "../state/layout";
import { useUi } from "../state/ui";

// A aba Editor: o VS Code de código aberto (VSCodium) rodando neste computador, na pasta da sessão. A página é uma
// vista nativa desenhada pelo Electron por cima deste painel (como o Navegador); o painel diz onde ela fica, mostra a
// barra do Malha (pacotes sugeridos, abrir no VS Code instalado) e, na primeira vez, o download.

const MB = (n: number) => Math.round(n / 1_000_000);

function useEditorState(): EditorState | null {
  const [s, setS] = useState<EditorState | null>(null);
  useEffect(() => {
    let alive = true;
    bridge.editor.state().then((x) => alive && setS(x), () => undefined);
    const off = bridge.editor.onState((x) => alive && setS(x));
    return () => {
      alive = false;
      off();
    };
  }, []);
  return s;
}

/** Os pacotes sugeridos. A caixa aberta fica onde o editor é desenhado: enquanto ela está aberta, o editor some. */
function Packs({ project, conversationId, open, setOpen }: { project: Project; conversationId: string | null; open: EditorPack["id"] | null; setOpen(id: EditorPack["id"] | null): void }) {
  const [packs, setPacks] = useState<EditorPack[]>([]);
  const [working, setWorking] = useState<EditorPack["id"] | null>(null);
  const notify = useUi((s) => s.notify);
  useEffect(() => {
    let alive = true;
    bridge.editor.packs(project.id, conversationId).then((p) => alive && setPacks(p), () => undefined);
    return () => {
      alive = false;
    };
  }, [project.id, conversationId]);
  const install = async (id: EditorPack["id"]) => {
    setWorking(id);
    try {
      setPacks(await bridge.editor.installPack(project.id, conversationId, id));
      notify({ kind: "info", text: t("Pacote instalado. Se o editor já estava aberto, recarregue a janela dele (Ctrl+Shift+P → Recarregar janela).") });
    } catch (err) {
      notify({ kind: "error", text: errorText(err) });
    } finally {
      setWorking(null);
    }
  };
  const shown = packs.find((p) => p.id === open);
  return (
    <>
      {packs.map((p) => {
        const done = p.extensions.every((x) => x.installed);
        return (
          <button key={p.id} className={`ed-chip${open === p.id ? " on" : ""}`} onClick={() => setOpen(open === p.id ? null : p.id)} aria-expanded={open === p.id} title={p.reason}>
            {done ? <Check size={12} aria-hidden /> : <Blocks size={12} aria-hidden />} {t("Pacote {name}", { name: p.name })}
          </button>
        );
      })}
      {shown && (
        <div className="ed-pack" role="dialog" aria-label={t("Pacote {name}", { name: shown.name })}>
          <div className="ed-pack-head">
            <strong>{t("Pacote {name}", { name: shown.name })}</strong>
            <button className="icon-btn" onClick={() => setOpen(null)} aria-label={t("Fechar")}>
              <X size={13} />
            </button>
          </div>
          <span className="muted">
            {t("Sugerido porque {reason}. As extensões vêm do Open VSX e ficam só no editor: os agentes não as usam.", { reason: shown.reason })}
          </span>
          <ul>
            {shown.extensions.map((x) => (
              <li key={x.id}>
                {x.installed ? <Check size={12} aria-hidden className="ok" /> : <span className="ed-dot" aria-hidden />}
                <span>{x.name}</span>
                <span className="muted mono">{x.id}</span>
              </li>
            ))}
          </ul>
          {shown.id === "dotnet" && <p className="muted ed-note">{t("O C# Dev Kit e o IntelliCode são da Microsoft e só existem na loja dela. Aqui o C# usa o servidor de linguagem livre: autocompletar, erros, ir para definição e depurar funcionam.")}</p>}
          {shown.extensions.some((x) => !x.installed) && (
            <button className="primary" disabled={working !== null} onClick={() => void install(shown.id)}>
              {working === shown.id ? t("Instalando…") : t("Instalar o pacote")}
            </button>
          )}
        </div>
      )}
    </>
  );
}

export function EditorPanel({ project }: { project: Project }) {
  const s = useEditorState();
  const notify = useUi((x) => x.notify);
  const conversationId = useChat((x) => (x.current && x.current.state === "active" ? x.current.id : null));
  const busy = useChat((x) => x.busy);
  // Revisão: código de outra pessoa não abre no editor embutido (ele roda sem o modo restrito).
  const reviewing = useChat((x) => !!x.current?.review && x.current.state === "active");
  const area = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState(false);
  const [opening, setOpening] = useState(false);
  const [hasCode, setHasCode] = useState(false);
  // A página nativa cobre o que estiver por cima: some com menus, diálogos e a paleta abertos.
  const covered = useLayout((x) => x.menuOpen || x.dragging);
  const modal = useUi((x) => x.paletteOpen || x.settingsOpen || x.projectOpen || x.reviewPickOpen || x.githubSetupOpen || x.sonarSetupOpen);
  const [packOpen, setPackOpen] = useState<EditorPack["id"] | null>(null);
  const hidden = covered || modal || packOpen !== null;

  useEffect(() => {
    bridge.editor.hasInstalled().then(setHasCode, () => undefined);
  }, []);

  // Abre a pasta da sessão (de novo, quando você troca de sessão).
  useEffect(() => {
    if (!s?.installed || isSimulated || reviewing) return;
    let alive = true;
    setOpening(true);
    bridge.editor
      .open(project.id, conversationId)
      .then(() => alive && setOpened(true))
      .catch((err) => alive && notify({ kind: "error", text: errorText(err) }))
      .finally(() => alive && setOpening(false));
    return () => {
      alive = false;
    };
  }, [s?.installed, project.id, conversationId, reviewing, notify]);

  // Diz ao Electron onde desenhar o editor; esconde ao sair.
  useEffect(() => {
    const el = area.current;
    if (!el || !opened) return;
    if (hidden || reviewing) {
      void bridge.editor.place(null).catch(() => undefined);
      return;
    }
    let frame = 0;
    const place = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const r = el.getBoundingClientRect();
        void bridge.editor.place(r.width > 20 && r.height > 20 ? { x: r.left, y: r.top, width: r.width, height: r.height } : null).catch(() => undefined);
      });
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    window.addEventListener("resize", place);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      window.removeEventListener("resize", place);
      void bridge.editor.place(null).catch(() => undefined);
    };
  }, [hidden, opened, reviewing]);

  const install = () => bridge.editor.install().catch((err) => notify({ kind: "error", text: errorText(err) }));

  if (!s) return null;
  return (
    <section className="ed" aria-label={t("Editor")}>
      <div className="ed-bar">
        <strong>VS Code</strong>
        <span className="muted">{conversationId ? t("na cópia desta sessão") : t("na pasta do projeto")}</span>
        {busy && <span className="ed-warn">{t("o time está trabalhando nesta pasta: o editor mostra as mudanças dele ao salvar")}</span>}
        <span className="spacer" />
        {s.installed && !reviewing && <Packs project={project} conversationId={conversationId} open={packOpen} setOpen={setPackOpen} />}
        {hasCode && (
          <button className="link-btn" onClick={() => bridge.editor.openInstalled(project.id, conversationId).catch((err) => notify({ kind: "error", text: errorText(err) }))}>
            <ExternalLink size={12} aria-hidden /> {t("Abrir no VS Code instalado")}
          </button>
        )}
      </div>
      <div className="ed-page" ref={area}>
        {!s.installed ? (
          <div className="ed-empty">
            <Code2 size={24} aria-hidden />
            <strong>{t("O editor ainda não está neste computador")}</strong>
            <p className="muted">
              {t("É o VS Code de código aberto (VSCodium, licença MIT), com extensões do Open VSX. Ele roda só neste computador e abre a pasta da sessão. O download tem {mb} MB e acontece uma vez; o Malha confere a assinatura (SHA-256) antes de abrir.", { mb: MB(s.sizeBytes) })}
            </p>
            {s.downloading ? (
              <div className="ed-progress" role="progressbar" aria-valuemin={0} aria-valuemax={s.downloading.total} aria-valuenow={s.downloading.received}>
                <span className="ed-progress-bar">
                  <span style={{ width: `${Math.min(100, (100 * s.downloading.received) / s.downloading.total)}%` }} />
                </span>
                <span className="muted">
                  {t("{got} de {total} MB", { got: MB(s.downloading.received), total: MB(s.downloading.total) })}
                </span>
                <button onClick={() => void bridge.editor.cancelInstall()}>{t("Cancelar")}</button>
              </div>
            ) : (
              <button className="primary" onClick={() => void install()} disabled={isSimulated}>
                <Download size={13} aria-hidden /> {t("Baixar o editor ({mb} MB)", { mb: MB(s.sizeBytes) })}
              </button>
            )}
            {s.error && <p className="field-error">{s.error}</p>}
            {isSimulated && <p className="muted">{t("Na prévia sem Electron não há editor: no app, ele aparece aqui.")}</p>}
          </div>
        ) : reviewing ? (
          <div className="ed-empty">
            <ShieldAlert size={22} aria-hidden />
            <strong>{t("Esta revisão não abre no editor embutido")}</strong>
            <p className="muted">{t("O código é de outra pessoa, e o editor embutido roda sem o modo restrito: configurações, tarefas e extensões do PR poderiam rodar código neste computador. Leia o diff na aba Código ou abra no VS Code instalado, que pergunta se você confia na pasta.")}</p>
          </div>
        ) : (
          <div className="ed-empty">
            <Code2 size={22} aria-hidden />
            <p className="muted">{opening ? t("Abrindo o editor…") : s.error ? s.error : t("O editor aparece aqui.")}</p>
          </div>
        )}
      </div>
    </section>
  );
}
