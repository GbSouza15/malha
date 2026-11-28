import { ArrowRight, Bot, FilePlus2, MessagesSquare, RefreshCw, Search, Settings2, Workflow, X, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { bridge } from "../../lib/bridge";
import { newDocument, openRecentDocument } from "../../lib/commands";
import { claudeSpend, greeting, loadHomePrefs, saveHomePrefs, usd, type HomePrefs } from "../../lib/home";
import { intlLocale, t } from "../../lib/i18n";
import { compact } from "../../lib/usageView";
import { useProjects } from "../../state/projects";
import { useAgents } from "../../state/agents";
import { useLibrary } from "../../state/library";
import { useUi, type AppView } from "../../state/ui";
import { useUsage } from "../../state/usage";
import { AgentAvatar } from "../cosmos/AgentAvatar";
import { errorText } from "../../lib/errors";

function useClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

function Launcher({ go }: { go(view: AppView, before?: () => Promise<unknown> | void): void }) {
  const [q, setQ] = useState("");
  const recent = useLibrary((s) => s.items);
  const agents = useAgents((s) => s.agents);
  const projects = useProjects((s) => s.list);
  type Item = { key: string; icon: LucideIcon | null; critter?: { icon: string; color: string }; label: string; hint: string; run(): void };
  const items: Item[] = [
    { key: "time", icon: MessagesSquare, label: t("Conversar com o time"), hint: t("pedir algo ao projeto"), run: () => go("team") },
    ...projects.map((p) => ({ key: `p-${p.id}`, icon: MessagesSquare, label: p.name, hint: t("conversa do projeto"), run: () => go("team", () => useProjects.getState().select(p.id)) })),
    { key: "novo", icon: FilePlus2, label: t("Novo pipeline"), hint: t("começar do zero"), run: () => go("pipelines", () => newDocument()) },
    ...recent.map((r) => ({ key: r.path, icon: Workflow, label: r.name, hint: t("pipeline"), run: () => go("pipelines", () => openRecentDocument(r.path)) })),
    ...agents.map((a) => ({ key: a.id, icon: null, critter: { icon: a.icon, color: a.color }, label: a.name, hint: t("conversar"), run: () => go("agents", () => useAgents.getState().select(a.id)) })),
    { key: "uso", icon: Bot, label: t("Uso das assinaturas"), hint: t("limites e consumo"), run: () => go("usage") },
  ];
  const term = q.trim().toLowerCase();
  const shown = (term ? items.filter((i) => i.label.toLowerCase().includes(term)) : items).slice(0, 5);
  return (
    <div className="home-launcher">
      <label className="home-search">
        <Search size={17} aria-hidden />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && shown[0]) shown[0].run();
          }}
          placeholder={t("Abrir um pipeline, falar com um agente…")}
          aria-label={t("Abrir um pipeline ou falar com um agente")}
          spellCheck={false}
        />
      </label>
      <div className="home-chips">
        {shown.map((i) => (
          <button key={i.key} onClick={i.run} title={i.hint}>
            {i.critter ? <AgentAvatar icon={i.critter.icon} size={18} /> : i.icon ? <i.icon size={13} aria-hidden /> : null}
            <span>{i.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Uma linha discreta com o gasto estimado e os limites; clicar abre a área de Uso. */
/** Os limites das assinaturas já ficam no rodapé da barra lateral; aqui fica só o gasto. */
function UsageStrip({ onOpen }: { onOpen(): void }) {
  const activity = useUsage((s) => s.activity);
  const rows = activity?.claude ?? [];
  const today = claudeSpend(rows, 1);
  const week = claudeSpend(rows, 7);
  const month = claudeSpend(rows, 30);
  const hint = t("Gasto estimado pelo preço da API, somando todo o uso do Claude Code neste computador (todos os projetos, não só o Malha). Na assinatura, o que limita são os limites do plano. Clique para ver o uso.");
  // Os registros levam alguns segundos para ser lidos: até lá, nada de "US$ 0,00"
  if (!activity)
    return (
      <button className="home-strip" onClick={onOpen} title={hint}>
        <span>{t("Calculando o gasto…")}</span>
      </button>
    );
  return (
    <button className="home-strip" onClick={onOpen} title={hint}>
      <span>
        <b>{usd(today.usd)}</b> {t("hoje")}
      </span>
      <span>
        <b>{usd(week.usd)}</b> {t("7 dias")}
      </span>
      <span>
        <b>{usd(month.usd)}</b> {t("30 dias")}
      </span>
      <span className="home-strip-tokens">{t("{n} tokens", { n: compact(month.tokens) })}</span>
    </button>
  );
}

function SettingsPanel({ prefs, onChange, onClose }: { prefs: HomePrefs; onChange(p: HomePrefs): void; onClose(): void }) {
  const set = (patch: Partial<HomePrefs>) => onChange({ ...prefs, ...patch });
  const widget = (k: keyof HomePrefs["widgets"], v: boolean) => onChange({ ...prefs, widgets: { ...prefs.widgets, [k]: v } });
  return (
    <div className="home-settings" role="dialog" aria-label={t("Personalizar a tela de início")}>
      <header>
        <strong>{t("Personalizar")}</strong>
        <button className="icon-btn" onClick={onClose} aria-label={t("Fechar")}>
          <X size={15} />
        </button>
      </header>
      <p className="home-settings-note">{t("A foto vem do Bing (Microsoft), uma por dia, e fica guardada neste computador.")}</p>
      <label className="check">
        <input type="checkbox" checked={prefs.motion === "full"} onChange={(e) => set({ motion: e.target.checked ? "full" : "off" })} />
        <span>{t("Foto em movimento lento")}</span>
      </label>
      <fieldset>
        <legend>{t("Mostrar")}</legend>
        {(
          [
            ["clock", t("Relógio e saudação")],
            ["launcher", t("Busca e atalhos")],
            ["usage", t("Uso e gasto")],
          ] as const
        ).map(([k, label]) => (
          <label key={k} className="check">
            <input type="checkbox" checked={prefs.widgets[k]} onChange={(e) => widget(k, e.target.checked)} />
            <span>{label}</span>
          </label>
        ))}
      </fieldset>
      <label className="check">
        <input type="checkbox" checked={prefs.onStart} onChange={(e) => set({ onStart: e.target.checked })} />
        <span>{t("Abrir o Malha nesta tela")}</span>
      </label>
    </div>
  );
}

type Photo = { image: string; title: string; credit: string; index: number; total: number };

// Guardados fora do componente: ao sair do Início e voltar, a foto continua a mesma, sem recarregar nem piscar.
let lastPhoto: Photo | null = null;
let lastPhotoIndex = 0;

/** A tela de início: a foto do dia de fundo, o relógio, a busca e o uso. */
export function HomeView() {
  const [prefs, setPrefs] = useState<HomePrefs>(loadHomePrefs);
  const [settings, setSettings] = useState(false);
  const [diving, setDiving] = useState(false);
  const [photoIndex, setPhotoIndexState] = useState(lastPhotoIndex);
  const setPhotoIndex = (f: (i: number) => number) => setPhotoIndexState((i) => (lastPhotoIndex = f(i)));
  const [photo, setPhotoState] = useState<Photo | null>(lastPhoto);
  const setPhoto = (p: Photo | null) => setPhotoState((lastPhoto = p));
  const [photoError, setPhotoError] = useState<string | null>(null);
  const now = useClock();

  useEffect(() => {
    void useUsage.getState().loadActivity();
    void useUsage.getState().loadPlans();
    void useLibrary.getState().load();
  }, []);

  useEffect(() => {
    let alive = true;
    setPhotoError(null);
    if (lastPhoto && lastPhoto.index === photoIndex % Math.max(1, lastPhoto.total)) return;
    bridge.home
      .photo(photoIndex)
      .then((p) => alive && setPhoto(p))
      .catch((err: unknown) => {
        if (!alive) return;
        setPhoto(null);
        setPhotoError(errorText(err));
      });
    return () => {
      alive = false;
    };
  }, [photoIndex]);

  /** Vai para outra área: a foto se aproxima e escurece antes de trocar. */
  const go = (view: AppView, before?: () => Promise<unknown> | void) => {
    if (diving) return;
    setDiving(true);
    const dive = new Promise<void>((r) => setTimeout(r, 450));
    void Promise.all([dive, Promise.resolve(before?.())]).then(() => useUi.getState().setView(view));
  };

  const update = (p: HomePrefs) => {
    setPrefs(p);
    saveHomePrefs(p);
  };
  const reroll = () => setPhotoIndex((i) => i + 1);
  const time = now.toLocaleTimeString(intlLocale(), { hour: "2-digit", minute: "2-digit" });
  const date = now.toLocaleDateString(intlLocale(), { weekday: "long", day: "numeric", month: "long" });
  const w = prefs.widgets;
  const credit = photo
    ? photo.credit.replace(/\s*\(©.*$/, "") || photo.title
    : photoError
      ? t("Sem foto agora ({error})", { error: photoError })
      : t("Buscando a foto do dia…");
  const rerollLabel = t("Outra foto");

  return (
    <main className={`home${diving ? " is-diving" : ""}${prefs.motion === "off" ? " is-still" : ""}`} aria-label={t("Início")}>
      {photo && (
        <div className="home-photo" aria-hidden>
          <img key={photo.index} src={photo.image} alt="" draggable={false} />
        </div>
      )}
      <div className="home-shade" aria-hidden />
      <div className="home-top">
        {w.clock && (
          <div className="home-clock">
            <span className="home-time">{time}</span>
            <span className="home-date">
              {greeting(now)} · {date}
            </span>
          </div>
        )}
        {w.launcher && <Launcher go={go} />}
        <button className="home-gear icon-btn" onClick={() => setSettings((s) => !s)} aria-label={t("Personalizar a tela de início")} title={t("Personalizar")}>
          <Settings2 size={18} />
        </button>
      </div>
      {settings && <SettingsPanel prefs={prefs} onChange={update} onClose={() => setSettings(false)} />}
      <div className="home-bottom">
        <div className="home-credit">
          <span className="home-credit-text" title={photo ?`${photo.title}\n${photo.credit}` : undefined}>
            {credit}
          </span>
          <button className="icon-btn" onClick={reroll} title={rerollLabel} aria-label={rerollLabel}>
            <RefreshCw size={13} />
          </button>
          <button className="home-go" onClick={() => go("pipelines")}>
            {t("Pipelines")} <ArrowRight size={13} aria-hidden />
          </button>
        </div>
        {w.usage && <UsageStrip onOpen={() => go("usage")} />}
      </div>
    </main>
  );
}
