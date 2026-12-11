import { BookOpen, CircleAlert, CircleCheck, Eye, FileText, Search, SquareTerminal, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { InstalledSkill, SkillAudit, SkillFileInfo, SkillPreview, SkillSearchHit } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { t } from "../lib/i18n";
import { popularHits, SKILL_TOPICS } from "../lib/skillTopics";
import { useAgents } from "../state/agents";
import { AgentAvatar } from "./AgentAvatar";

// Skills do skills.sh: instruções prontas (um SKILL.md e às vezes exemplos e scripts) que o agente abre quando o
// pedido combina. Ficam numa pasta do Malha, fora do repositório; cada uma vale só para quem estiver ligado nela.

/** Quem usa: a IA da conversa (quando não é um agente salvo) ou um agente salvo. */
const TEAM = "time";

const kb = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 })} KB`);
const count = (n: number) => n.toLocaleString();

const RISK: Record<string, string> = { medium: t("atenção: risco médio"), high: t("atenção: risco alto"), critical: t("atenção: risco crítico") };

function auditText(a: SkillAudit): string {
  if (a.risk === null) return t("sem resposta");
  if (a.flagged) return RISK[a.risk] ?? t("atenção: alertas");
  return t("passou");
}

function Audits({ audits }: { audits: SkillAudit[] }) {
  return (
    <div className="skill-block">
      <span className="skill-block-label">{t("Auditorias de segurança (do skills.sh)")}</span>
      {audits.map((a) => (
        <div key={a.provider} className={`skill-row${a.flagged ? " is-warn" : ""}`}>
          {a.flagged ? <CircleAlert size={13} aria-hidden /> : <CircleCheck size={13} aria-hidden />}
          <span className="skill-row-main">{a.provider}</span>
          <span className="skill-row-note">{auditText(a)}</span>
        </div>
      ))}
    </div>
  );
}

function Files({ files }: { files: SkillFileInfo[] }) {
  const scripts = files.some((f) => f.script);
  return (
    <div className="skill-block">
      <span className="skill-block-label">{t("O que vem nela")}</span>
      <div className="skill-files">
        {files.map((f) => (
          <div key={f.path} className="skill-row">
            {f.script ? <SquareTerminal size={13} aria-hidden /> : <FileText size={13} aria-hidden />}
            <code className="skill-row-main">{f.path}</code>
            {f.script && <span className="skill-row-note is-warn">{t("script")}</span>}
            <span className="skill-row-note">{kb(f.size)}</span>
          </div>
        ))}
      </div>
      {scripts && <span className="field-hint">{t("Um script só roda se o agente puder rodar comandos; no modo “Me perguntar”, ele pergunta antes.")}</span>}
    </div>
  );
}

/** As chaves de "quem usa": o time do Malha e cada agente salvo. */
function WhoUses({ value, onChange, disabled }: { value: string[]; onChange(next: string[]): void; disabled?: boolean }) {
  const agents = useAgents((s) => s.agents);
  const rows = [{ id: TEAM, name: t("Time do Malha"), hint: t("a IA da conversa, quando não é um agente seu"), icon: null as string | null }, ...agents.filter((a) => a.provider === "claude").map((a) => ({ id: a.id, name: a.name, hint: "", icon: a.icon }))];
  return (
    <div className="skill-block">
      <span className="skill-block-label">{t("Quem usa")}</span>
      {rows.map((r) => {
        const on = value.includes(r.id);
        return (
          <label key={r.id} className="skill-who">
            {r.icon ? <AgentAvatar icon={r.icon} name={r.name} size={22} /> : <span className="skill-glyph" aria-hidden><BookOpen size={12} /></span>}
            <span className="skill-row-main">
              <strong>{r.name}</strong>
              {r.hint && <span className="muted"> · {r.hint}</span>}
            </span>
            <input type="checkbox" role="switch" className="switch" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked ? [...value, r.id] : value.filter((x) => x !== r.id))} />
          </label>
        );
      })}
      <span className="field-hint">{t("Agentes do Codex não usam skills.")}</span>
    </div>
  );
}

type Selected = { kind: "hit"; hit: SkillSearchHit } | { kind: "installed"; id: string };

/** Uma skill do skills.sh na lista (da busca ou das populares). */
function HitRow({ hit, on, have, onOpen }: { hit: SkillSearchHit; on: boolean; have: boolean; onOpen(): void }) {
  return (
    <button className={`skill-hit${on ? " on" : ""}`} onClick={onOpen}>
      <span className="skill-hit-name">
        <strong>{hit.name}</strong>
        <code>{hit.source}</code>
      </span>
      <span className="skill-hit-meta">
        <span>{t("{n} instalações", { n: count(hit.installs) })}</span>
        {have && <span>{t("instalada")}</span>}
      </span>
    </button>
  );
}

/** As populares de cada tema, guardadas enquanto o app está aberto: trocar de tela não busca de novo. */
const topicCache = new Map<string, SkillSearchHit[]>();

export function SkillsView() {
  const [installed, setInstalled] = useState<InstalledSkill[]>([]);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SkillSearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState<Selected | null>(null);
  const [preview, setPreview] = useState<SkillPreview | null>(null);
  const [usedBy, setUsedBy] = useState<string[]>([TEAM]);
  const [showMd, setShowMd] = useState(false);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const searchSeq = useRef(0);
  const previewSeq = useRef(0);
  const [topic, setTopic] = useState(0);
  const [popular, setPopular] = useState<SkillSearchHit[] | null>(() => topicCache.get(SKILL_TOPICS[0]!.query) ?? null);
  const [popularError, setPopularError] = useState(false);
  const topicSeq = useRef(0);

  useEffect(() => {
    void bridge.skills.list().then(setInstalled);
    void useAgents.getState().load();
  }, []);

  // Populares do tema escolhido: uma busca comum no skills.sh, guardada para não repetir. Só vale a do último tema.
  useEffect(() => {
    const { query: q } = SKILL_TOPICS[topic]!;
    const cached = topicCache.get(q);
    setPopularError(false);
    if (cached) {
      setPopular(cached);
      return;
    }
    const seq = ++topicSeq.current;
    setPopular(null);
    bridge.skills
      .search(q)
      .then((r) => {
        const list = popularHits(r);
        topicCache.set(q, list);
        if (seq === topicSeq.current) setPopular(list);
      })
      .catch(() => seq === topicSeq.current && setPopularError(true));
  }, [topic]);

  // Busca com uma pausa curta depois da última tecla; só vale a resposta da busca mais nova.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setHits(null);
      setSearching(false);
      return;
    }
    const seq = ++searchSeq.current;
    setSearching(true);
    const timer = setTimeout(() => {
      bridge.skills
        .search(q)
        .then((r) => seq === searchSeq.current && (setHits(r), setError(null)))
        .catch((e: unknown) => seq === searchSeq.current && setError(e instanceof Error ? e.message : String(e)))
        .finally(() => seq === searchSeq.current && setSearching(false));
    }, 300);
    return () => clearTimeout(timer);
  }, [query]);

  const current = selected?.kind === "installed" ? installed.find((s) => s.id === selected.id) : undefined;
  /** Baixa para mostrar (sem gravar). Só vale a resposta do último pedido: cliques rápidos não se misturam. */
  const loadPreview = (source: string, slug: string) => {
    const seq = ++previewSeq.current;
    setPreview(null);
    setChecking(true);
    void bridge.skills
      .preview(source, slug)
      .then((p) => seq === previewSeq.current && setPreview(p))
      .catch((e: unknown) => seq === previewSeq.current && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => seq === previewSeq.current && setChecking(false));
  };
  const reset = () => {
    previewSeq.current++;
    setPreview(null);
    setChecking(false);
    setShowMd(false);
    setError(null);
  };
  const open = (hit: SkillSearchHit) => {
    const have = installed.find((s) => s.source === hit.source && s.slug === hit.slug);
    if (have) return openInstalled(have);
    reset();
    setSelected({ kind: "hit", hit });
    setUsedBy([TEAM]);
    loadPreview(hit.source, hit.slug);
  };
  const openInstalled = (s: InstalledSkill) => {
    reset();
    setSelected({ kind: "installed", id: s.id });
  };
  /** Numa instalada, o preview é a versão de agora no skills.sh: igual, nada a fazer; diferente, dá para atualizar. */
  const update = current && preview && preview.hash !== current.hash ? preview : null;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const install = () =>
    run(async () => {
      if (!preview) return;
      const s = await bridge.skills.install(preview.source, preview.slug, preview.hash, current?.usedBy ?? usedBy);
      setInstalled((list) => [...list.filter((x) => x.id !== s.id), s]);
      openInstalled(s);
    });

  const changeUsedBy = (next: string[]) =>
    run(async () => {
      if (!current) return;
      const s = await bridge.skills.setUsedBy(current.id, next);
      setInstalled((list) => list.map((x) => (x.id === s.id ? s : x)));
    });

  const remove = () =>
    run(async () => {
      if (!current || !window.confirm(t("Remover a skill “{name}”? Os agentes deixam de usar.", { name: current.name }))) return;
      await bridge.skills.remove(current.id);
      setInstalled((list) => list.filter((x) => x.id !== current.id));
      setSelected(null);
    });

  const agents = useAgents((s) => s.agents);
  const whoLabel = useMemo(() => {
    const names = new Map(agents.map((a) => [a.id, a.name]));
    return (s: InstalledSkill) => (s.usedBy.length === 0 ? t("ninguém") : s.usedBy.map((id) => (id === TEAM ? t("time do Malha") : (names.get(id) ?? "?"))).join(", "));
  }, [agents]);

  const detail = current ?? preview;
  const fresh = preview && !current;
  const sel = (s: Selected) => (selected?.kind === s.kind && (s.kind === "hit" ? selected.kind === "hit" && selected.hit.source === s.hit.source && selected.hit.slug === s.hit.slug : selected.kind === "installed" && selected.id === s.id));

  return (
    <main className="page skills">
      <div className="page-inner skills-inner">
        <header className="skills-head">
          <div className="skills-title">
            <h1>{t("Skills")}</h1>
            <p className="muted">{t("Instruções prontas que um agente segue quando o pedido combina. Você escolhe quem usa cada uma.")}</p>
          </div>
          <label className="skills-search">
            <Search size={14} aria-hidden />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("Buscar no skills.sh")} aria-label={t("Buscar no skills.sh")} spellCheck={false} />
            <span className="skills-search-src">skills.sh</span>
          </label>
        </header>

        <div className="skills-body">
          <div className="skills-lists">
            <section className="skill-block" aria-label={t("Instaladas")}>
              <span className="skill-block-label">{t("Instaladas")}</span>
              {installed.length === 0 && <p className="muted skills-empty">{t("Nenhuma ainda. Escolha uma das populares abaixo ou busque no skills.sh.")}</p>}
              {installed.map((s) => (
                <button key={s.id} className={`skill-installed${sel({ kind: "installed", id: s.id }) ? " on" : ""}`} onClick={() => openInstalled(s)}>
                  <span className="skill-glyph" aria-hidden>
                    <BookOpen size={13} />
                  </span>
                  <span className="skill-row-main">
                    <strong>{s.name}</strong>
                    <span className="muted">
                      {s.source} · {whoLabel(s)}
                    </span>
                  </span>
                </button>
              ))}
            </section>

            {query.trim().length < 2 && (
              <section className="skill-block" aria-label={t("Populares para programar")}>
                <span className="skill-block-label">{t("Populares para programar")}</span>
                <div className="skill-topics" role="tablist" aria-label={t("Temas")}>
                  {SKILL_TOPICS.map((tp, i) => (
                    <button key={tp.query} role="tab" aria-selected={i === topic} className={i === topic ? "on" : ""} onClick={() => setTopic(i)}>
                      {tp.label}
                    </button>
                  ))}
                </div>
                {popularError && <p className="muted skills-empty">{t("Não deu para falar com o skills.sh agora. Tente de novo daqui a pouco.")}</p>}
                {!popular && !popularError && <p className="muted skills-empty">{t("buscando…")}</p>}
                {popular?.length === 0 && <p className="muted skills-empty">{t("Nada neste tema agora.")}</p>}
                {popular?.map((h) => (
                  <HitRow key={`${h.source}/${h.slug}`} hit={h} on={sel({ kind: "hit", hit: h })} have={installed.some((s) => s.source === h.source && s.slug === h.slug)} onOpen={() => open(h)} />
                ))}
              </section>
            )}

            {query.trim().length >= 2 && (
              <section className="skill-block" aria-label={t("Resultados")}>
                <span className="skill-block-label">
                  {t("No skills.sh · “{q}”", { q: query.trim() })}
                  {searching && <span className="muted"> · {t("buscando…")}</span>}
                </span>
                {hits?.length === 0 && !searching && <p className="muted skills-empty">{t("Nada encontrado. Tente outras palavras, em inglês.")}</p>}
                {hits?.map((h) => (
                  <HitRow key={`${h.source}/${h.slug}`} hit={h} on={sel({ kind: "hit", hit: h })} have={installed.some((s) => s.source === h.source && s.slug === h.slug)} onOpen={() => open(h)} />
                ))}
              </section>
            )}
          </div>

          <aside className="skill-detail" aria-label={t("Detalhes da skill")}>
            {!selected && <p className="muted">{t("Escolha uma skill para ver as auditorias, os arquivos e quem usa.")}</p>}
            {selected && !detail && !error && <p className="muted">{t("Baixando para mostrar antes de instalar…")}</p>}
            {detail && (
              <>
                <div className="skill-detail-head">
                  <strong>{detail.name}</strong>
                  <code>{detail.source}</code>
                  {detail.description && <span className="muted">{detail.description}</span>}
                </div>
                {(fresh || update) && preview && <Audits audits={preview.audits} />}
                {current && preview && !update && <span className="field-hint">{t("Está igual à do skills.sh.")}</span>}
                {update && <span className="field-hint is-warn">{t("Mudou no skills.sh: confira as auditorias e os arquivos abaixo antes de atualizar.")}</span>}
                <Files files={update?.files ?? detail.files} />
                {current ? <WhoUses value={current.usedBy} onChange={(v) => void changeUsedBy(v)} disabled={busy} /> : <WhoUses value={usedBy} onChange={setUsedBy} disabled={busy} />}
                {showMd && preview && <pre className="skill-md">{preview.skillMd}</pre>}
                <div className="row skill-actions">
                  {current && !preview && (
                    <button disabled={checking} onClick={() => loadPreview(current.source, current.slug)}>
                      {checking ? t("Procurando…") : t("Procurar atualização")}
                    </button>
                  )}
                  {preview && (fresh || update) && (
                    <button onClick={() => setShowMd((v) => !v)} aria-expanded={showMd}>
                      <Eye size={13} aria-hidden /> {showMd ? t("Esconder SKILL.md") : t("Ver SKILL.md")}
                    </button>
                  )}
                  {current && (
                    <button className="danger" disabled={busy} onClick={() => void remove()}>
                      <Trash2 size={13} aria-hidden /> {t("Remover")}
                    </button>
                  )}
                  <span className="spacer" />
                  {(fresh || update) && (
                    <button className="primary" disabled={busy} onClick={() => void install()}>
                      {update ? t("Atualizar") : t("Instalar")}
                    </button>
                  )}
                </div>
                <span className="field-hint">{t("Fica numa pasta do Malha, fora do repositório. Os agentes não leem as skills da sua máquina nem as do repositório: só as ligadas aqui.")}</span>
              </>
            )}
            {error && <p className="field-error">{error}</p>}
          </aside>
        </div>
      </div>
    </main>
  );
}
