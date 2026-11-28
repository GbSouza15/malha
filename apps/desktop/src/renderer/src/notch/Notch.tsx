import type { GateRequest, RunEvent, TokenUsage } from "@malha/engine/types";
import { addUsage } from "@malha/engine/usage";
import { Activity, AppWindow, BarChart3, Bot, Check, EyeOff, FilePlus2, KeyRound, Music2, Pause, Play, SkipBack, SkipForward, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ActiveRunInfo, ClaudeAuthState, MediaState, NotchAction, PermissionPrompt, PlanWindow, UsageDay, UsagePlans } from "../../../shared/api";
import { appLabel } from "../../../shared/notchMedia";
import { bridge } from "../lib/bridge";
import { claudeSpend, usd } from "../lib/home";
import { t } from "../lib/i18n";
import { tokensText } from "../lib/tokens";
import { windowShort } from "../lib/usageView";
import { Mark } from "./Mark";
import { moodOf } from "./mood";

// O entalhe: fechado, uma pílula do tamanho do que mostra (a marca animada e uma palavra); com a janela da frente
// usando o alto da tela (abas do navegador), só uma faixa fina na borda. Passando o mouse (ou quando algo precisa de
// você), abre com a música, as execuções, os pedidos esperando resposta, os limites e os atalhos.

/** Largura do entalhe aberto. */
const OPEN_WIDTH = 460;
/** Altura da pílula e da faixa fina (aberto, soma a altura do painel, medida). */
const PILL_HEIGHT = 28;
const SLIM_HEIGHT = 6;

interface RunLive {
  current?: string;
  usage?: TokenUsage;
}

const playingNow = (m: MediaState | null) => !!m && !m.none && m.status === "Playing";
const since = (iso: string, now: number) => {
  const s = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  return s < 3600 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
};

/** Barra de texto do tema terminal: ▕████░░░░▏ */
const textBar = (pct: number, cells = 8) => {
  const full = Math.round((Math.min(100, Math.max(0, pct)) / 100) * cells);
  return `▕${"█".repeat(full)}${"░".repeat(cells - full)}▏`;
};

/** Uma linha de limites: "Claude 5h 6% · sem. 31%" (no tema terminal, com a barra em blocos antes do número). */
function LimitLine({ name, windows }: { name: string; windows: PlanWindow[] }) {
  return (
    <span>
      {name}{" "}
      {windows.map((w, i) => (
        <span key={i}>
          {i > 0 && " · "}
          {windowShort(w)} <span className="ascii-only">{textBar(w.usedPercent)} </span>
          {Math.round(w.usedPercent)}%
        </span>
      ))}
    </span>
  );
}

export function Notch() {
  const [actives, setActives] = useState<ActiveRunInfo[]>([]);
  const [live, setLive] = useState<Record<string, RunLive>>({});
  const [gates, setGates] = useState<GateRequest[]>([]);
  const [permissions, setPermissions] = useState<PermissionPrompt[]>([]);
  const [media, setMedia] = useState<MediaState | null>(null);
  const [plans, setPlans] = useState<UsagePlans | null>(null);
  const [days, setDays] = useState<UsageDay[] | null>(null);
  const [auth, setAuth] = useState<ClaudeAuthState | null>(null);
  const [open, setOpen] = useState(false);
  const [topBusy, setTopBusy] = useState(false);
  const [pillWidth, setPillWidth] = useState(120);
  const pillRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [panelHeight, setPanelHeight] = useState(0);
  const [peek, setPeek] = useState(false);
  const [lastFinish, setLastFinish] = useState<{ ok: boolean; at: number } | undefined>();
  const [lastActivity, setLastActivity] = useState(Date.now());
  const [now, setNow] = useState(Date.now());
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const bgRef = useRef<HTMLDivElement>(null);
  const flip = useRef<{ w: number; h: number; left: number } | null>(null);
  const actRef = useRef(actives);
  actRef.current = actives;

  // Primeiro o retrato do que já está acontecendo; depois, tudo por eventos
  useEffect(() => {
    void bridge.notch.state().then((s) => {
      setActives(s.actives);
      setGates(s.gates);
      setPermissions(s.permissions);
      setMedia(s.media);
      setTopBusy(s.top);
      document.documentElement.dataset.look = s.look;
    });
    const touch = () => setLastActivity(Date.now());
    const offs = [
      bridge.notch.onLook((look) => (document.documentElement.dataset.look = look)),
      bridge.run.onActiveChanged((list) => {
        setActives(list);
        touch();
      }),
      bridge.run.onEvent((e: RunEvent) => {
        touch();
        if (e.type === "node.started") {
          const label = actRef.current.find((a) => a.runId === e.runId)?.labels[e.nodeId] ?? e.nodeId;
          setLive((l) => ({ ...l, [e.runId]: { ...l[e.runId], current: label } }));
        } else if (e.type === "node.finished") {
          setLive((l) => ({ ...l, [e.runId]: { ...l[e.runId], usage: addUsage(l[e.runId]?.usage, e.usage) } }));
          setGates((g) => g.filter((x) => x.runId !== e.runId || x.nodeId !== e.nodeId));
          setPermissions((p) => p.filter((x) => x.runId !== e.runId || x.nodeId !== e.nodeId));
        } else if (e.type === "run.finished") {
          setLastFinish({ ok: e.status === "completed", at: Date.now() });
          setLive((l) => {
            const { [e.runId]: _, ...rest } = l;
            return rest;
          });
          setGates((g) => g.filter((x) => x.runId !== e.runId));
          setPermissions((p) => p.filter((x) => x.runId !== e.runId));
        }
      }),
      bridge.run.onGate((g) => {
        setGates((list) => [...list.filter((x) => x.runId !== g.runId || x.nodeId !== g.nodeId), g]);
        flash();
      }),
      bridge.run.onPermission((p) => {
        setPermissions((list) => [...list.filter((x) => x.requestId !== p.requestId), p]);
        flash();
      }),
      bridge.notch.onAskResolved((r) => {
        if (r.kind === "gate") setGates((g) => g.filter((x) => x.runId !== r.runId || x.nodeId !== r.id));
        else setPermissions((p) => p.filter((x) => x.runId !== r.runId || x.requestId !== r.id));
      }),
      bridge.notch.onTop(setTopBusy),
      bridge.notch.onMedia((m) => {
        setMedia(m);
        if (playingNow(m)) touch();
      }),
    ];
    return () => offs.forEach((off) => off());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // O login aparece na pílula: confere a cada 5 minutos (o processo principal guarda a resposta)
  useEffect(() => {
    const load = () => void bridge.notch.auth().then(setAuth).catch(() => undefined);
    load();
    const id = setInterval(load, 5 * 60_000);
    return () => clearInterval(id);
  }, []);

  // Limites e gasto só aparecem no painel: lidos ao abrir, no máximo a cada 5 minutos (ler custa processo e disco)
  const loadedAt = useRef(0);
  const openNow = open || peek;
  useEffect(() => {
    if (!openNow || Date.now() - loadedAt.current < 5 * 60_000) return;
    loadedAt.current = Date.now();
    void bridge.notch.plans().then(setPlans).catch(() => undefined);
    void bridge.notch.claudeDays().then(setDays).catch(() => undefined);
  }, [openNow]);

  // O relógio só corre rápido com o painel aberto ou algo rodando; parado, basta para o "cochilando" chegar
  const busy = actives.length > 0;
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), openNow || busy ? 1000 : 30_000);
    return () => clearInterval(id);
  }, [openNow, busy]);

  /** Algo precisa de você: o entalhe abre sozinho por uns segundos. */
  const flash = () => {
    setPeek(true);
    setTimeout(() => setPeek(false), 8_000);
  };

  // Com mais de uma execução, diz de qual é o pedido (ex.: "Time de Malha Sound"), para saber qual aba precisa de você.
  const runOf = (runId: string) => {
    const run = actives.find((a) => a.runId === runId);
    return actives.length > 1 && run ? <em className="notch-run-of"> · {run.name}</em> : null;
  };
  const asks = gates.length + permissions.length;
  const playing = playingNow(media);
  const mood = moodOf({ asks, running: actives.length, lastFinish, playing, lastActivity, now });
  const expanded = open || peek;
  // Com as abas do navegador lá em cima, fica só a faixa fina (a menos que esteja aberto)
  const slim = topBusy && !expanded;
  const needsLogin = !!auth && auth.installed && !auth.loggedIn && !auth.unknown;


  const enter = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    // Na faixa fina, espera um pouco mais: passar o mouse pelas abas não deve abrir
    openTimer.current = setTimeout(() => setOpen(true), slimRef.current ? 320 : 120);
    setLastActivity(Date.now());
  };
  const leave = () => {
    if (openTimer.current) clearTimeout(openTimer.current);
    closeTimer.current = setTimeout(() => setOpen(false), 350);
  };
  const slimRef = useRef(slim);
  slimRef.current = slim;
  // Quem sabe se o mouse entrou ou saiu é o processo principal (vê o cursor de verdade)
  const enterRef = useRef(enter);
  const leaveRef = useRef(leave);
  enterRef.current = enter;
  leaveRef.current = leave;
  useEffect(() => bridge.notch.onPointer((inside) => (inside ? enterRef.current() : leaveRef.current())), []);

  // Pílula compacta: a marca e uma linha do que mais importa agora (pedido > login > execução > música > nada)
  const label = (runId: string, nodeId: string) => actives.find((a) => a.runId === runId)?.labels[nodeId] ?? nodeId;
  const summary = useMemo(() => {
    if (asks > 1) return t("{n} pedidos esperando você", { n: asks });
    if (permissions[0]) return t("{who} quer usar {tool}", { who: label(permissions[0].runId, permissions[0].nodeId), tool: permissions[0].tool });
    if (gates[0]) return t("Aprovar {who}?", { who: gates[0].agent ?? label(gates[0].runId, gates[0].nodeId) });
    if (needsLogin) return t("Entre de novo no Claude");
    if (actives.length > 1) return t("{n} rodando", { n: actives.length });
    if (actives[0]) return live[actives[0].runId]?.current ?? actives[0].name;
    return "Malha";
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asks, permissions, gates, needsLogin, actives, live]);
  // Com música e nada mais acontecendo, a pílula vira o player
  const showTrack = playing && !!media?.title && asks === 0 && !needsLogin && actives.length === 0;

  const today = days ? claudeSpend(days, 1) : null;
  const claudeWin = plans?.claude.windows ?? [];
  const codexWin = plans?.codex.windows ?? [];
  // A pílula tem a largura do que ela mostra (medida), para a transição de largura funcionar
  useEffect(() => {
    const el = pillRef.current;
    if (!el) return;
    const measure = () => setPillWidth(Math.ceil(el.offsetWidth));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // O painel fica sempre montado (escondido pelo recorte): assim abrir e fechar animam a altura, nos dois sentidos
  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const measure = () => setPanelHeight(Math.ceil(el.scrollHeight));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const width = expanded ? OPEN_WIDTH : slim ? 132 : pillWidth;
  const height = expanded ? PILL_HEIGHT + panelHeight : slim ? SLIM_HEIGHT : PILL_HEIGHT;
  // Animação só com transform (a placa de vídeo faz sozinha, a 60 quadros): o entalhe já fica do tamanho novo, e o fundo
  // preto parte do tamanho antigo (escala) até o novo; a linha da pílula desliza até o lugar novo em vez de pular.
  // Mudar largura e altura a cada quadro custava o dobro de tempo por quadro nesta janela.
  useLayoutEffect(() => {
    const bg = bgRef.current;
    const pill = pillRef.current;
    if (!bg || !pill) return;
    const left = pill.getBoundingClientRect().left;
    const prev = flip.current;
    flip.current = { w: width, h: height, left };
    if (!prev || (prev.w === width && prev.h === height)) return;
    bg.style.transition = "none";
    bg.style.transform = `scale(${prev.w / width}, ${prev.h / height})`;
    pill.style.transition = "none";
    pill.style.transform = `translateX(${prev.left - left}px)`;
    void bg.offsetWidth;
    const id = requestAnimationFrame(() => {
      bg.style.transition = "";
      bg.style.transform = "";
      pill.style.transition = "";
      pill.style.transform = "";
    });
    return () => cancelAnimationFrame(id);
  }, [width, height]);

  // O processo principal só deixa o desenho pegar o mouse: manda o tamanho final uma vez por mudança (mandar a cada
  // quadro da animação custava quadros). O entalhe fica no meio da janela, colado no alto.
  useEffect(() => {
    void bridge.notch.setShape({ x: (window.innerWidth - width) / 2, y: 0, width, height });
  }, [width, height]);

  const act = (a: NotchAction) => {
    setOpen(false);
    void bridge.notch.action(a);
  };

  return (
    <div ref={boxRef} className={`notch${expanded ? " is-open" : ""}${slim ? " is-slim" : ""} mood-${mood}`} style={{ width, height }}>
      <div className="notch-bg" ref={bgRef} aria-hidden />
      <div className="notch-pill">
        <div className="notch-pill-content" ref={pillRef}>
          {showTrack ? (
            <>
              {media?.cover ? <img className="notch-mini-cover" src={media.cover} alt="" /> : <Mark mood={mood} />}
              <span className="notch-summary is-track">{media?.title}</span>
              <button className="notch-mini" onClick={() => void bridge.notch.media("toggle")} aria-label={t("Pausar")}>
                <Pause size={13} />
              </button>
              <button className="notch-mini" onClick={() => void bridge.notch.media("next")} disabled={!media?.canNext} aria-label={t("Próxima")}>
                <SkipForward size={13} />
              </button>
            </>
          ) : (
            <>
              <Mark mood={mood} />
              <span className="notch-summary">{summary}</span>
              {asks === 0 && actives.length === 1 && <span className="notch-time">{since(actives[0]!.startedAt, now)}</span>}
            </>
          )}
        </div>
        {/* Sempre montados (invisíveis fechado): assim a entrada deles também anima */}
        <span className="notch-head-actions">
          <button
            className="notch-close"
            onClick={() => act("hide")}
            title={t("Esconder o entalhe. Para ele voltar: Configurações, ou o ícone do Malha perto do relógio.")}
            aria-label={t("Esconder o entalhe")}
            aria-hidden={!expanded}
            tabIndex={expanded ? 0 : -1}
          >
            <EyeOff size={14} />
          </button>
          <button className="notch-close" onClick={() => setOpen(false)} aria-label={t("Fechar")} aria-hidden={!expanded} tabIndex={expanded ? 0 : -1}>
            <X size={14} />
          </button>
        </span>
      </div>

      {/* Sempre montado; aparece seção por seção quando abre (notch.css) */}
      <div className="notch-panel" ref={panelRef} aria-hidden={!expanded}>
          {media && !media.none && (
            <section className="notch-media">
              {media.cover ? <img src={media.cover} alt="" /> : <div className="notch-cover"><Music2 size={18} aria-hidden /></div>}
              <div className="notch-track">
                <strong>{media.title || t("Sem título")}</strong>
                <span>{[media.artist, appLabel(media.app)].filter(Boolean).join(" · ")}</span>
              </div>
              <button onClick={() => void bridge.notch.media("prev")} disabled={!media.canPrev} aria-label={t("Anterior")}>
                <SkipBack size={15} />
              </button>
              <button className="notch-play" onClick={() => void bridge.notch.media("toggle")} aria-label={playing ? t("Pausar") : t("Tocar")}>
                {playing ? <Pause size={16} /> : <Play size={16} />}
              </button>
              <button onClick={() => void bridge.notch.media("next")} disabled={!media.canNext} aria-label={t("Próxima")}>
                <SkipForward size={15} />
              </button>
            </section>
          )}

          {(asks > 0 || actives.length > 0) && (
            <section className="notch-runs">
              {permissions.map((p) => (
                <div key={p.requestId} className="notch-ask">
                  <span>
                    <strong>{actives.find((a) => a.runId === p.runId)?.labels[p.nodeId] ?? p.nodeId}</strong>{runOf(p.runId)} {t("quer usar {tool}", { tool: p.tool })}
                    {p.detail ? <em>{p.detail}</em> : null}
                  </span>
                  <button className="notch-yes" onClick={() => void bridge.notch.respondPermission(p.runId, p.requestId, true)}>
                    <Check size={13} aria-hidden /> {t("Permitir")}
                  </button>
                  <button onClick={() => void bridge.notch.respondPermission(p.runId, p.requestId, false)}>{t("Negar")}</button>
                </div>
              ))}
              {gates.map((g) => (
                <div key={`${g.runId}|${g.nodeId}`} className="notch-ask">
                  <span>
                    <strong>{g.agent ?? actives.find((a) => a.runId === g.runId)?.labels[g.nodeId] ?? g.nodeId}</strong>{runOf(g.runId)} {g.prompt}
                  </span>
                  <button className="notch-yes" onClick={() => void bridge.notch.respondGate(g.runId, g.nodeId, true)}>
                    <Check size={13} aria-hidden /> {t("Aprovar")}
                  </button>
                  <button onClick={() => void bridge.notch.respondGate(g.runId, g.nodeId, false)}>{t("Reprovar")}</button>
                </div>
              ))}
              {actives.map((a) => (
                <div key={a.runId} className="notch-run">
                  <span className="notch-dot" aria-hidden />
                  <span className="notch-run-name">
                    {a.name}
                    {live[a.runId]?.current ? <span> · {live[a.runId]!.current}</span> : null}
                  </span>
                  {live[a.runId]?.usage && <span className="notch-muted">{tokensText(live[a.runId]!.usage)}</span>}
                  <span className="notch-muted">{since(a.startedAt, now)}</span>
                </div>
              ))}
            </section>
          )}

          {needsLogin && (
            <section className="notch-login">
              <KeyRound size={14} aria-hidden />
              <span>{t("O login do Claude Code expirou.")}</span>
              <button className="notch-yes" onClick={() => act("login")}>
                {t("Entrar de novo")}
              </button>
            </section>
          )}

          {(claudeWin.length > 0 || codexWin.length > 0 || today) && (
            <section className="notch-limits">
              {claudeWin.length > 0 && <LimitLine name="Claude" windows={claudeWin} />}
              {codexWin.length > 0 && <LimitLine name="Codex" windows={codexWin} />}
              {today && <span className="notch-today">{t("hoje {cost}", { cost: usd(today.usd) })}</span>}
            </section>
          )}

          <section className="notch-actions">
            <button onClick={() => act("open")} title={t("Abrir o Malha")}>
              <AppWindow size={13} aria-hidden /> {t("Abrir")}
            </button>
            <button onClick={() => act("newPipeline")}>
              <FilePlus2 size={13} aria-hidden /> {t("Novo pipeline")}
            </button>
            <button onClick={() => act("agents")}>
              <Bot size={13} aria-hidden /> {t("Agentes")}
            </button>
            <button onClick={() => act("activities")}>
              <Activity size={13} aria-hidden /> {t("Atividades")}
            </button>
            <button onClick={() => act("usage")}>
              <BarChart3 size={13} aria-hidden /> {t("Uso")}
            </button>
          </section>
        </div>
    </div>
  );
}
