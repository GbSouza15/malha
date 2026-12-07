import { ArrowLeft, ArrowRight, Bot, Eraser, Globe, MousePointerClick, RotateCw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { BrowserState } from "../../../shared/api";
import { bridge, isSimulated } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { t } from "../lib/i18n";
import { useDraft } from "../state/draft";
import { useLayout } from "../state/layout";
import { useUi } from "../state/ui";

// O navegador embutido ao lado da Conversa. A página em si é desenhada pelo Electron por cima deste painel (uma
// WebContentsView): o painel só diz onde ela fica e mostra a barra de endereço. Você e os agentes usam o mesmo
// navegador, com os mesmos logins.

const EMPTY: BrowserState = { alive: false, url: "", title: "", loading: false, canGoBack: false, canGoForward: false, agent: null, notice: null };

export function useBrowserState(): BrowserState {
  const [s, setS] = useState<BrowserState>(EMPTY);
  useEffect(() => {
    let alive = true;
    bridge.browser.state().then((x) => alive && setS(x), () => undefined);
    const off = bridge.browser.onState((x) => alive && setS(x));
    return () => {
      alive = false;
      off();
    };
  }, []);
  return s;
}

export function BrowserPanel({ onClose }: { onClose(): void }) {
  const s = useBrowserState();
  const notify = useUi((x) => x.notify);
  const [address, setAddress] = useState("");
  const [editing, setEditing] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  // A página é uma vista nativa por cima da janela: some enquanto o menu Layout está aberto ou uma divisória é
  // arrastada, senão ela cobre o menu e rouba o mouse.
  const hidden = useLayout((x) => x.menuOpen || x.dragging);

  // A barra mostra o endereço atual, menos enquanto você digita.
  useEffect(() => {
    if (!editing) setAddress(s.url === "about:blank" ? "" : s.url);
  }, [s.url, editing]);

  // Diz ao Electron onde desenhar a página; esconde ao sair.
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    if (hidden) {
      void bridge.browser.place(null).catch(() => undefined);
      return;
    }
    let frame = 0;
    const place = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const r = el.getBoundingClientRect();
        void bridge.browser.place(r.width > 20 && r.height > 20 ? { x: r.left, y: r.top, width: r.width, height: r.height } : null).catch(() => undefined);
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
      void bridge.browser.place(null).catch(() => undefined);
    };
  }, [hidden]);

  const fail = (err: unknown) => notify({ kind: "error", text: errorText(err) });

  // Modo design: você clica num elemento da página e ele vai para o campo da Conversa (com um print dele).
  const [picking, setPicking] = useState(false);
  useEffect(() => () => void bridge.browser.pickCancel().catch(() => undefined), []);
  const pickElement = () => {
    if (picking) {
      void bridge.browser.pickCancel().catch(() => undefined);
      return;
    }
    setPicking(true);
    bridge.browser
      .pick()
      .then((p) => {
        if (!p) return;
        useDraft.getState().put({ text: p.text, files: p.image ? [p.image] : [] });
        useUi.getState().setSessionTab("chat");
      })
      .catch(fail)
      .finally(() => setPicking(false));
  };
  const go = () => {
    if (!address.trim()) return;
    setEditing(false);
    bridge.browser.open(address).catch(fail);
  };

  return (
    <aside className="browser-panel" aria-label={t("Navegador")}>
      <div className="browser-bar">
        <button className="icon-btn" disabled={!s.canGoBack} onClick={() => bridge.browser.back().catch(fail)} title={t("Voltar")} aria-label={t("Voltar")}>
          <ArrowLeft size={14} />
        </button>
        <button className="icon-btn" disabled={!s.canGoForward} onClick={() => bridge.browser.forward().catch(fail)} title={t("Avançar")} aria-label={t("Avançar")}>
          <ArrowRight size={14} />
        </button>
        <button className="icon-btn" disabled={!s.alive} onClick={() => bridge.browser.reload().catch(fail)} title={t("Recarregar")} aria-label={t("Recarregar")}>
          <RotateCw size={13} className={s.loading ? "spin" : undefined} />
        </button>
        <input
          className="browser-address"
          value={address}
          onFocus={(e) => {
            setEditing(true);
            e.target.select();
          }}
          onBlur={() => setEditing(false)}
          onChange={(e) => setAddress(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") go();
            if (e.key === "Escape") (e.target as HTMLInputElement).blur();
          }}
          placeholder={t("Endereço ou busca")}
          aria-label={t("Endereço")}
          spellCheck={false}
        />
        <button
          className={`icon-btn${picking ? " on" : ""}`}
          disabled={!s.alive || !s.url || s.url === "about:blank" || s.agent !== null}
          onClick={pickElement}
          aria-pressed={picking}
          title={picking ? t("Cancelar a seleção (Esc)") : t("Selecionar um elemento da página e mandar para a Conversa")}
          aria-label={t("Selecionar elemento")}
        >
          <MousePointerClick size={14} />
        </button>
        <button
          className="icon-btn"
          onClick={() => window.confirm(t("Apagar logins, cookies e histórico do navegador do Malha? Você vai precisar entrar de novo nos sites.")) && bridge.browser.clearData().catch(fail)}
          title={t("Apagar logins e cookies do navegador")}
          aria-label={t("Apagar logins e cookies")}
        >
          <Eraser size={14} />
        </button>
        <button className="icon-btn" onClick={onClose} title={t("Fechar o navegador")} aria-label={t("Fechar o navegador")}>
          <X size={15} />
        </button>
      </div>
      {picking && (
        <div className="browser-status is-picking" role="status">
          <MousePointerClick size={13} aria-hidden /> {t("Clique no elemento que você quer mostrar ao agente · Esc cancela")}
        </div>
      )}
      {!picking && (s.agent || s.notice) && (
        <div className={`browser-status${s.agent ? " is-agent" : ""}`} role="status">
          {s.agent ? (
            <>
              <Bot size={13} aria-hidden /> {t("{name} está usando o navegador", { name: s.agent })}
            </>
          ) : (
            s.notice
          )}
        </div>
      )}
      <div className="browser-page" ref={area}>
        {/* A página aparece por cima disto; o texto só se vê enquanto ela não existe. */}
        <div className="browser-empty">
          <Globe size={22} aria-hidden />
          <strong>{t("Navegador do Malha")}</strong>
          <p className="muted">
            {isSimulated
              ? t("Na prévia sem Electron não há página: no app, o site aparece aqui.")
              : t("Digite um endereço acima. Os logins que você fizer aqui ficam guardados e os agentes do projeto podem usá-los.")}
          </p>
          <p className="muted">
            {t("Ler é livre. Para clicar e digitar num site, o agente pede sua liberação uma vez por pedido; compras, pagamentos e exclusões pedem sempre. Senhas e cartões, só você digita.")}
          </p>
        </div>
      </div>
    </aside>
  );
}
