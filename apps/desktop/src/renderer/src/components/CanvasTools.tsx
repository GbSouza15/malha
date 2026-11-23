import { useReactFlow, useStore } from "@xyflow/react";
import {
  CornerDownRight,
  Slash,
  Spline,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  Diamond,
  Hand,
  Map as MapIcon,
  MessagesSquare,
  Maximize,
  Minus,
  MousePointer2,
  Pencil,
  Play,
  Plus,
  Search,
  Square,
  Circle,
  StickyNote,
  Type,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { NODE_TYPE_HINT, NODE_TYPE_LABEL, type NodeType } from "../lib/flow";
import { t } from "../lib/i18n";
import { useFitToGraph } from "../lib/useFit";
import { useChatMode } from "../lib/chatMode";
import { useValidation } from "../lib/useValidation";
import { useEditor } from "../state/editor";
import { useAgents } from "../state/agents";
import { asksOf, useRun } from "../state/run";
import { useChat } from "../state/chat";
import { useUi, type CanvasTool, type EdgeStyle } from "../state/ui";
import { AgentAvatar } from "./cosmos/AgentAvatar";
import { NodeIcon } from "./icons";

const ADDABLE: NodeType[] = ["agent", "chat", "trigger", "check", "command", "gate", "router", "fork", "join", "end"];

/** Largura do painel de edição + margens (ver `.inspector` no CSS) e metade do tamanho de uma etapa. */
const INSPECTOR_SPACE = 0; // a edição abre num modal: o canvas fica todo visível
const NODE_HALF_W = 140;
const NODE_HALF_H = 96;

/** Fecha um popover ao clicar fora dele ou apertar Esc. */
function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && close();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, close]);
  return ref;
}

function AddMenu() {
  const { screenToFlowPosition } = useReactFlow();
  const addNode = useEditor((s) => s.addNode);
  const hasChat = useChatMode() !== null;
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));

  const addAgentStep = useEditor((s) => s.addAgentStep);
  const agents = useAgents((s) => s.agents);

  const spot = () => {
    setOpen(false);
    const rect = document.querySelector(".canvas")?.getBoundingClientRect();
    const jitter = (Math.random() - 0.5) * 80;
    // A etapa nova fica selecionada e abre o painel à direita: centraliza na parte do canvas que continua visível.
    const visibleWidth = rect ? Math.max(rect.width - INSPECTOR_SPACE, rect.width / 2) : 0;
    const center = rect
      ? { x: rect.left + visibleWidth / 2 - NODE_HALF_W + jitter, y: rect.top + rect.height / 2 - NODE_HALF_H + jitter }
      : { x: 400, y: 300 };
    return screenToFlowPosition(center);
  };
  const add = (type: NodeType) => addNode(type, spot());

  return (
    <div className="popover-anchor" ref={ref}>
      <button className="tool tool-main" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="menu">
        <Plus size={16} aria-hidden /> {t("Adicionar etapa")} <ChevronDown size={14} aria-hidden />
      </button>
      {open && (
        <div className="popover add-menu" role="menu">
          {agents.length > 0 && (
            <>
              <span className="section-label add-section">{t("Seus agentes")}</span>
              {agents.map((a) => (
                <button
                  key={a.id}
                  role="menuitem"
                  className="add-item"
                  title={a.purpose.trim().length > 120 ? `${a.purpose.trim().slice(0, 400)}${a.purpose.trim().length > 400 ? "…" : ""}` : undefined}
                  onClick={() => addAgentStep({ id: a.id, name: a.name }, spot())}
                >
                  <AgentAvatar icon={a.icon} size={32} />
                  <span className="add-text">
                    <strong>{a.name}</strong>
                    <span>{a.purpose.trim() || (a.provider === "codex" ? t("Agente do Codex") : t("Agente do Claude"))}</span>
                  </span>
                </button>
              ))}
              <span className="section-label add-section">{t("Etapas")}</span>
            </>
          )}
          {ADDABLE.map((type) => (
            <button
              key={type}
              role="menuitem"
              className="add-item"
              onClick={() => add(type)}
              disabled={type === "chat" && hasChat}
              title={type === "chat" && hasChat ? t("O pipeline já tem um chat") : undefined}
            >
              <NodeIcon type={type} />
              <span className="add-text">
                <strong>{NODE_TYPE_LABEL[type]}</strong>
                <span>{NODE_TYPE_HINT[type]}</span>
              </span>
            </button>
          ))}
          <p className="popover-foot">{t("Para ligar duas etapas, arraste da bolinha à direita de uma até a outra.")}</p>
        </div>
      )}
    </div>
  );
}

/** Reabre a conversa escondida; avisa quando chegou resposta ou um pedido está em andamento. */
function ChatToggle({ onOpen }: { onOpen: () => void }) {
  const count = useChat((s) => s.messages.length);
  const busy = useChat((s) => s.busy);
  const asking = useRun((s) => !!asksOf(s, true).chatGate || !!asksOf(s, true).chatPermission);
  // O que já estava na conversa quando ela foi escondida não é novidade.
  const [seen] = useState(count);
  const fresh = count > seen;
  const hint = asking ? t("A conversa está esperando você") : busy ? t("Trabalhando no pedido…") : fresh ? t("Chegou resposta na conversa") : t("Mostra o painel da conversa");
  return (
    <button className="primary run-btn chat-toggle" onClick={onOpen} title={hint} aria-label={`${t("Conversa")}: ${hint}`}>
      <MessagesSquare size={15} aria-hidden />
      {t("Conversa")}
      {(fresh || busy || asking) && <span className={`chat-dot${asking ? " is-asking" : busy ? " is-busy" : ""}`} aria-hidden />}
    </button>
  );
}

function RunControls() {
  const validation = useValidation();
  const running = useRun((s) => s.status === "running");
  const setRunDialog = useUi((s) => s.setRunDialog);
  const problemsOpen = useUi((s) => s.problemsOpen);
  const setProblems = useUi((s) => s.setProblems);
  const ref = useDismiss(problemsOpen, () => setProblems(false));
  const issues = validation.ok ? [] : validation.issues;
  // Numa conversa, os pedidos são feitos pelo chat ao lado.
  const conversation = useChatMode() !== null;
  const chatHidden = useUi((s) => s.chatHidden);
  const setChatHidden = useUi((s) => s.setChatHidden);

  return (
    <div className="float float-right">
      <div className="popover-anchor" ref={ref}>
        <button
          className={`status-pill${issues.length ? " is-bad" : ""}`}
          onClick={() => setProblems(!problemsOpen)}
          aria-expanded={problemsOpen}
          title={issues.length ? t("Ver o que precisa ser corrigido") : t("O pipeline está pronto para salvar e executar")}
        >
          {issues.length ? <CircleAlert size={15} aria-hidden /> : <CircleCheck size={15} aria-hidden />}
          {issues.length ? (issues.length === 1 ? t("1 problema") : t("{n} problemas", { n: issues.length })) : t("Pronto")}
        </button>
        {problemsOpen && (
          <div className="popover problems-pop" role="dialog" aria-label={t("Problemas do pipeline")}>
            {issues.length === 0 ? (
              <p className="muted">{t("Nenhum problema. O pipeline pode ser salvo e executado.")}</p>
            ) : (
              <>
                <strong>{t("Corrija antes de executar")}</strong>
                <ul>
                  {issues.map((i, k) => (
                    <li key={k}>{i}</li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </div>
      {conversation && chatHidden && <ChatToggle onOpen={() => setChatHidden(false)} />}
      {!conversation && (
        <button className="primary run-btn" onClick={() => setRunDialog(true)} title={running ? t("Roda de novo, ao mesmo tempo (numa pasta livre ou isolada em um worktree)") : t("Escolhe a tarefa e a pasta, e roda o pipeline")}>
          <Play size={15} fill="currentColor" aria-hidden />
          {running ? t("Executar outra") : t("Executar")}
        </button>
      )}
    </div>
  );
}

const DRAW_TOOLS: Array<{ tool: CanvasTool; icon: LucideIcon; label: string; hint: string }> = [
  { tool: "hand", icon: Hand, label: t("Mover"), hint: t("Arraste a tela e as etapas (o jeito de sempre)") },
  { tool: "select", icon: MousePointer2, label: t("Selecionar"), hint: t("Arraste para selecionar várias coisas") },
  { tool: "pencil", icon: Pencil, label: t("Lápis"), hint: t("Desenhe à mão livre no canvas") },
  { tool: "note", icon: StickyNote, label: t("Nota"), hint: t("Clique no canvas para colar uma nota") },
];
const SHAPES: Array<{ tool: CanvasTool; icon: LucideIcon; label: string }> = [
  { tool: "rect", icon: Square, label: t("Retângulo") },
  { tool: "ellipse", icon: Circle, label: t("Elipse") },
  { tool: "diamond", icon: Diamond, label: t("Losango") },
];

/** O que procurar em cada etapa: tudo o que se lê nela. */
function searchableText(spec: Record<string, unknown>): string {
  return ["label", "id", "role", "systemPrompt", "command", "prompt", "task", "instructions"].map((k) => (typeof spec[k] === "string" ? spec[k] : "")).join(" ");
}

function CanvasSearch() {
  const open = useUi((s) => s.searchOpen);
  const setOpen = useUi((s) => s.setSearch);
  const nodes = useEditor((s) => s.nodes);
  const annotations = useEditor((s) => s.meta.annotations);
  const selectOnly = useEditor((s) => s.selectOnly);
  const { setCenter, getZoom } = useReactFlow();
  const [query, setQuery] = useState("");
  const ref = useDismiss(open, () => setOpen(false));

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const steps = nodes
      .filter((n) => searchableText(n.data.spec as unknown as Record<string, unknown>).toLowerCase().includes(q))
      .map((n) => ({ id: n.id, title: n.data.spec.label || n.id, kind: NODE_TYPE_LABEL[n.data.spec.type], x: n.position.x + NODE_HALF_W, y: n.position.y + NODE_HALF_H }));
    const notes = (annotations ?? [])
      .filter((a) => "text" in a && a.text.toLowerCase().includes(q))
      .map((a) => ({ id: a.id, title: "text" in a ? a.text.slice(0, 50) : "", kind: a.type === "note" ? t("Nota") : t("Texto"), x: a.x + ("w" in a ? a.w / 2 : 40), y: a.y + ("h" in a ? a.h / 2 : 10) }));
    return [...steps, ...notes].slice(0, 12);
  }, [query, nodes, annotations]);

  const go = (r: (typeof results)[number]) => {
    selectOnly(r.id);
    void setCenter(r.x, r.y, { zoom: Math.max(getZoom(), 0.9), duration: 300 });
    setOpen(false);
  };

  return (
    <div className="popover-anchor" ref={ref}>
      <button className={`tool${open ? " on" : ""}`} onClick={() => setOpen(!open)} title={t("Buscar nas etapas e anotações (Ctrl+F)")} aria-label={t("Buscar")} aria-expanded={open}>
        <Search size={15} aria-hidden /> <span className="tool-label">{t("Buscar")}</span>
      </button>
      {open && (
        <div className="popover canvas-search" role="search">
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && results[0]) go(results[0]);
            }}
            placeholder={t("Procurar no pipeline…")}
            aria-label={t("Procurar no pipeline")}
          />
          {query.trim() && results.length === 0 && <p className="muted">{t("Nada encontrado.")}</p>}
          {results.map((r) => (
            <button key={r.id} className="search-item" onClick={() => go(r)}>
              <strong>{r.title}</strong>
              <span className="muted">{r.kind}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ShapeMenu() {
  const tool = useUi((s) => s.canvasTool);
  const setTool = useUi((s) => s.setCanvasTool);
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  const active = SHAPES.find((s) => s.tool === tool);
  const Icon = active?.icon ?? Square;
  return (
    <div className="popover-anchor" ref={ref}>
      <button className={`tool${active ? " on" : ""}`} onClick={() => setOpen(!open)} title={t("Forma: clique no canvas para colocar")} aria-label={t("Forma")} aria-expanded={open}>
        <Icon size={15} aria-hidden /> <span className="tool-label">{t("Forma")}</span>
      </button>
      {open && (
        <div className="popover shape-menu" role="menu">
          {SHAPES.map((s) => (
            <button
              key={s.tool}
              role="menuitem"
              className="search-item"
              onClick={() => {
                setTool(s.tool);
                setOpen(false);
              }}
            >
              <s.icon size={15} aria-hidden /> {s.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Barra de baixo: como o mouse age no canvas, anotações e busca. */
function DrawBar() {
  const tool = useUi((s) => s.canvasTool);
  const setTool = useUi((s) => s.setCanvasTool);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") useUi.getState().setCanvasTool("hand");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="tools draw-bar" role="toolbar" aria-label={t("Anotações do canvas")}>
      {DRAW_TOOLS.map((d) => (
        <button key={d.tool} className={`tool${tool === d.tool ? " on" : ""}`} onClick={() => setTool(d.tool)} title={`${d.label}: ${d.hint}`} aria-label={d.label} aria-pressed={tool === d.tool}>
          <d.icon size={15} aria-hidden /> <span className="tool-label">{d.label}</span>
        </button>
      ))}
      <ShapeMenu />
      <button className={`tool${tool === "text" ? " on" : ""}`} onClick={() => setTool("text")} title={t("Texto: clique no canvas para escrever")} aria-label={t("Texto")} aria-pressed={tool === "text"}>
        <Type size={15} aria-hidden /> <span className="tool-label">{t("Texto")}</span>
      </button>
      <span className="tools-sep" aria-hidden />
      <CanvasSearch />
    </div>
  );
}

/** Zoom com a porcentagem à vista e o mapa. */
const EDGE_STYLE: Record<EdgeStyle, { label: string; next: EdgeStyle; icon: typeof Minus }> = {
  step: { label: t("Em ângulo"), next: "straight", icon: CornerDownRight },
  straight: { label: t("Retas"), next: "curved", icon: Slash },
  curved: { label: t("Curvas"), next: "step", icon: Spline },
};

function ZoomBar() {
  const { zoomIn, zoomOut, zoomTo } = useReactFlow();
  const zoom = useStore((s) => s.transform[2]);
  const minimap = useUi((s) => s.minimap);
  const setMinimap = useUi((s) => s.setMinimap);
  const edgeStyle = useUi((s) => s.edgeStyle);
  const setEdgeStyle = useUi((s) => s.setEdgeStyle);
  const es = EDGE_STYLE[edgeStyle];
  return (
    <div className="tools zoom-bar" role="toolbar" aria-label={t("Zoom")}>
      <button className="tool" onClick={() => void zoomOut({ duration: 120 })} aria-label={t("Diminuir o zoom")} title={t("Diminuir o zoom")}>
        <Minus size={15} aria-hidden />
      </button>
      <button className="tool zoom-value" onClick={() => void zoomTo(1, { duration: 120 })} title={t("Voltar para 100%")}>
        {Math.round(zoom * 100)}%
      </button>
      <button className="tool" onClick={() => void zoomIn({ duration: 120 })} aria-label={t("Aumentar o zoom")} title={t("Aumentar o zoom")}>
        <Plus size={15} aria-hidden />
      </button>
      <span className="tools-sep" aria-hidden />
      <button className={`tool${minimap ? " on" : ""}`} onClick={() => setMinimap(!minimap)} title={t("Mapa: mostra o pipeline inteiro em tamanho pequeno")} aria-label={t("Mapa")} aria-pressed={minimap}>
        <MapIcon size={15} aria-hidden /> <span className="tool-label">{t("Mapa")}</span>
      </button>
      <button
        className="tool"
        onClick={() => setEdgeStyle(es.next)}
        title={t("Ligações: {style}. Clique para trocar para {next}.", { style: es.label.toLowerCase(), next: EDGE_STYLE[es.next].label.toLowerCase() })}
        aria-label={t("Ligações {style}", { style: es.label.toLowerCase() })}
      >
        <es.icon size={15} aria-hidden />
      </button>
    </div>
  );
}

/** Zoom à esquerda e anotações depois dele, na mesma linha: quando não cabem, os nomes somem e ficam os ícones. */
function BottomBars() {
  // A conversa da execução cobre a direita do canvas: a linha termina antes dela.
  const transcript = useUi((s) => s.transcript !== null);
  return (
    <div className={`canvas-bottom${transcript ? " beside-transcript" : ""}`}>
      <ZoomBar />
      <DrawBar />
    </div>
  );
}

/** Ferramentas que flutuam sobre o canvas: adicionar etapas, organizar, enquadrar e executar. */
export function CanvasTools() {
  const fit = useFitToGraph();
  const organize = useEditor((s) => s.organize);
  return (
    <>
      <div className="float float-center tools" role="toolbar" aria-label={t("Ferramentas do canvas")}>
        <AddMenu />
        <span className="tools-sep" aria-hidden />
        <button
          className="tool"
          onClick={() => {
            organize();
            setTimeout(() => fit(200), 50);
          }}
          title={t("Alinha as etapas em colunas, a partir da entrada")}
        >
          <Workflow size={16} aria-hidden /> {t("Organizar")}
        </button>
        <button className="tool" onClick={() => fit(200)} title={t("Mostra o pipeline inteiro na tela")}>
          <Maximize size={15} aria-hidden /> {t("Enquadrar")}
        </button>
      </div>
      <RunControls />
      <BottomBars />
    </>
  );
}
