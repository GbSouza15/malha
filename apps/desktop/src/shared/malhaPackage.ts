import type { AgentProfile } from "@malha/conversation";
import type { McpServerPublic } from "./mcp";
import { isEffort } from "./effort";
import type { EffortLevel } from "./api";

// Pacote .malha: um arquivo para mandar a alguém (ou guardar) com pipelines e tudo o que eles usam: os agentes salvos,
// as lições de cada um e as ferramentas externas. Nunca leva segredos (só os nomes do que a pessoa precisa preencher)
// nem pastas do seu computador. Dentro do pacote, agentes e ferramentas se ligam por referências próprias ("a1", "t1").

export const PACKAGE_FORMAT = "malha-package";
export const PACKAGE_VERSION = 1;
const MAX_ITEMS = 200;

export interface PackageLesson {
  text: string;
  enabled: boolean;
}

export interface PackageAgent {
  ref: string;
  name: string;
  purpose: string;
  provider: "claude" | "codex";
  model: string | null;
  effort?: EffortLevel;
  mode: "ask" | "auto" | "readonly";
  color: string;
  icon: string;
  isolate: boolean;
  sonar?: "issues" | "analyze";
  web?: boolean;
  /** Referências das ferramentas do pacote. */
  tools: string[];
  lessons: PackageLesson[];
}

export interface PackageTool {
  ref: string;
  name: string;
  description?: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  /** Só os nomes: os valores ficam com quem exportou. */
  envKeys: string[];
  headerKeys: string[];
}

export interface PackagePipeline {
  name: string;
  /** O pipeline, com `agentId` e `mcp` trocados pelas referências do pacote. */
  graph: Record<string, unknown>;
  /** Lições das etapas sem agente salvo, por id da etapa. */
  stepLessons: Record<string, PackageLesson[]>;
}

export interface MalhaPackage {
  format: typeof PACKAGE_FORMAT;
  version: number;
  name: string;
  description?: string;
  exportedAt: string;
  pipelines: PackagePipeline[];
  agents: PackageAgent[];
  tools: PackageTool[];
}

type GraphLike = { id: string; nodes: Array<Record<string, unknown> & { id: string; type: string }>; [k: string]: unknown };
type LessonLike = { text: string; enabled: boolean };

/** Monta o pacote: os pipelines e os agentes pedidos, mais os agentes e ferramentas que eles usam. */
export function buildPackage(input: {
  name: string;
  description?: string;
  pipelines: Array<{ name: string; graph: GraphLike }>;
  agents: AgentProfile[];
  /** Todos os agentes salvos (para achar os que os pipelines chamam). */
  allAgents: AgentProfile[];
  tools: McpServerPublic[];
  lessonsOf(key: string): LessonLike[];
  now?: Date;
}): MalhaPackage {
  const agentIds = new Set(input.agents.map((a) => a.id));
  for (const p of input.pipelines) for (const n of p.graph.nodes) if (n.type === "agent" && typeof n.agentId === "string") agentIds.add(n.agentId);
  const agents = input.allAgents.filter((a) => agentIds.has(a.id));
  const missing = [...agentIds].filter((id) => !agents.some((a) => a.id === id));
  if (missing.length) throw new Error("um pipeline chama um agente que foi apagado: escolha outro antes de exportar");

  const toolIds = new Set<string>();
  for (const a of agents) for (const t of a.mcp ?? []) toolIds.add(t);
  for (const p of input.pipelines) for (const n of p.graph.nodes) if (n.type === "agent" && Array.isArray(n.mcp)) for (const t of n.mcp) if (typeof t === "string") toolIds.add(t);
  const tools = input.tools.filter((t) => toolIds.has(t.id));
  if (tools.length !== toolIds.size) throw new Error("um agente usa uma ferramenta externa que foi apagada: tire ela antes de exportar");

  const agentRef = new Map(agents.map((a, i) => [a.id, `a${i + 1}`]));
  const toolRef = new Map(tools.map((t, i) => [t.id, `t${i + 1}`]));
  const lessons = (key: string): PackageLesson[] => input.lessonsOf(key).map((l) => ({ text: l.text, enabled: l.enabled }));

  return {
    format: PACKAGE_FORMAT,
    version: PACKAGE_VERSION,
    name: input.name.trim() || "Pacote do Malha",
    ...(input.description?.trim() ? { description: input.description.trim() } : {}),
    exportedAt: (input.now ?? new Date()).toISOString(),
    pipelines: input.pipelines.map((p) => {
      const stepLessons: Record<string, PackageLesson[]> = {};
      const nodes = p.graph.nodes.map((n) => {
        if (n.type !== "agent") return n;
        const out: Record<string, unknown> = { ...n };
        if (typeof n.agentId === "string") out.agentId = agentRef.get(n.agentId);
        else {
          const l = lessons(`etapa:${p.graph.id}/${n.id}`);
          if (l.length) stepLessons[n.id] = l;
        }
        if (Array.isArray(n.mcp)) out.mcp = n.mcp.map((t) => toolRef.get(t as string));
        // Dados de uma execução resolvida não viajam
        delete out.fromAgent;
        return out;
      });
      return { name: p.name, graph: { ...p.graph, nodes }, stepLessons };
    }),
    agents: agents.map((a) => ({
      ref: agentRef.get(a.id)!,
      name: a.name,
      purpose: a.purpose,
      provider: a.provider,
      model: a.model,
      ...(a.effort ? { effort: a.effort } : {}),
      mode: a.mode,
      color: a.color,
      icon: a.icon,
      isolate: a.isolate,
      ...(a.sonar ? { sonar: a.sonar } : {}),
      ...(a.web ? { web: true } : {}),
      tools: (a.mcp ?? []).map((t) => toolRef.get(t)!),
      lessons: lessons(a.id),
    })),
    tools: tools.map((t) => ({
      ref: toolRef.get(t.id)!,
      name: t.name,
      ...(t.description ? { description: t.description } : {}),
      transport: t.transport,
      ...(t.transport === "stdio" ? { command: t.command ?? "", args: t.args ?? [] } : { url: t.url ?? "" }),
      envKeys: t.envKeys,
      headerKeys: t.headerKeys,
    })),
  };
}

const str = (v: unknown, max = 20_000): string => (typeof v === "string" ? v.slice(0, max) : "");
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v.slice(0, MAX_ITEMS) : []);
const lessonsFrom = (v: unknown): PackageLesson[] =>
  arr(v).flatMap((l) => {
    const x = l as Record<string, unknown>;
    const text = str(x?.text, 600).trim();
    return text ? [{ text, enabled: x.enabled !== false }] : [];
  });
const REF = /^[a-z]\d{1,4}$/;

/** Lê e confere um pacote (de outra pessoa: nada é confiado sem conferir). */
export function parsePackage(text: string): MalhaPackage {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error("o arquivo não é um pacote do Malha (JSON inválido)");
  }
  if (raw?.format !== PACKAGE_FORMAT) throw new Error("o arquivo não é um pacote do Malha");
  if (typeof raw.version !== "number" || raw.version > PACKAGE_VERSION) throw new Error("este pacote é de uma versão mais nova do Malha: atualize o app");

  const tools: PackageTool[] = arr(raw.tools).flatMap((t) => {
    const x = t as Record<string, unknown>;
    const ref = str(x?.ref, 8);
    const name = str(x?.name, 60).trim();
    if (!REF.test(ref) || !name) return [];
    const keys = (v: unknown) => arr(v).filter((k): k is string => typeof k === "string" && /^[A-Za-z_][A-Za-z0-9_-]{0,99}$/.test(k));
    const transport = x.transport === "http" ? "http" : "stdio";
    return [
      {
        ref,
        name,
        ...(str(x.description, 300) ? { description: str(x.description, 300) } : {}),
        transport,
        ...(transport === "stdio" ? { command: str(x.command, 500), args: arr(x.args).filter((a): a is string => typeof a === "string").slice(0, 40) } : { url: str(x.url, 2000) }),
        envKeys: keys(x.envKeys),
        headerKeys: keys(x.headerKeys),
      },
    ];
  });
  const toolRefs = new Set(tools.map((t) => t.ref));

  const agents: PackageAgent[] = arr(raw.agents).flatMap((a) => {
    const x = a as Record<string, unknown>;
    const ref = str(x?.ref, 8);
    const name = str(x?.name, 80).trim();
    if (!REF.test(ref) || !name) return [];
    return [
      {
        ref,
        name,
        purpose: str(x.purpose),
        provider: x.provider === "codex" ? "codex" : "claude",
        model: typeof x.model === "string" && x.model.trim() ? x.model.trim().slice(0, 80) : null,
        ...(isEffort(x.effort) ? { effort: x.effort } : {}),
        mode: x.mode === "auto" || x.mode === "readonly" ? x.mode : "ask",
        color: str(x.color, 20) || "#7458f5",
        icon: str(x.icon, 40) || "terra",
        isolate: x.isolate === true,
        ...(x.sonar === "issues" || x.sonar === "analyze" ? { sonar: x.sonar } : {}),
        ...(x.web === true ? { web: true } : {}),
        tools: arr(x.tools).filter((t): t is string => typeof t === "string" && toolRefs.has(t)),
        lessons: lessonsFrom(x.lessons),
      },
    ];
  });
  const agentRefs = new Set(agents.map((a) => a.ref));

  const pipelines: PackagePipeline[] = arr(raw.pipelines).flatMap((p) => {
    const x = p as Record<string, unknown>;
    const graph = x?.graph as Record<string, unknown> | undefined;
    if (!graph || typeof graph !== "object" || !Array.isArray(graph.nodes)) return [];
    for (const n of graph.nodes as Array<Record<string, unknown>>) {
      if (n?.type !== "agent") continue;
      if (n.agentId !== undefined && !agentRefs.has(n.agentId as string)) throw new Error("o pacote está incompleto: um pipeline chama um agente que não veio junto");
      if (n.mcp !== undefined && !(Array.isArray(n.mcp) && n.mcp.every((t) => toolRefs.has(t as string)))) throw new Error("o pacote está incompleto: uma etapa usa uma ferramenta que não veio junto");
    }
    const stepLessons: Record<string, PackageLesson[]> = {};
    for (const [k, v] of Object.entries((x.stepLessons ?? {}) as Record<string, unknown>).slice(0, MAX_ITEMS)) {
      const l = lessonsFrom(v);
      if (l.length) stepLessons[k] = l;
    }
    return [{ name: str(x.name, 120).trim() || str(graph.name, 120) || "Pipeline", graph, stepLessons }];
  });

  if (!pipelines.length && !agents.length) throw new Error("o pacote está vazio");
  return {
    format: PACKAGE_FORMAT,
    version: raw.version,
    name: str(raw.name, 120).trim() || "Pacote do Malha",
    ...(str(raw.description, 2000) ? { description: str(raw.description, 2000) } : {}),
    exportedAt: str(raw.exportedAt, 40),
    pipelines,
    agents,
    tools,
  };
}

export interface ImportPlan {
  agents: Array<{ ref: string; name: string; reuse?: string }>;
  tools: Array<{ ref: string; name: string; reuse?: string; needs: string[]; runs: string }>;
  pipelines: Array<{ name: string; steps: number }>;
  lessons: number;
  /** O que a pessoa precisa saber antes de importar. */
  warnings: string[];
}

/** O que vai acontecer: o que é novo, o que já existe aqui (reaproveita) e os avisos de segurança. */
export function planImport(pkg: MalhaPackage, existing: { agents: Pick<AgentProfile, "id" | "name">[]; tools: McpServerPublic[] }): ImportPlan {
  const tools = pkg.tools.map((t) => {
    const same = existing.tools.find((e) => e.name === t.name && e.transport === t.transport && (t.transport === "stdio" ? e.command === t.command && JSON.stringify(e.args ?? []) === JSON.stringify(t.args ?? []) : e.url === t.url));
    return {
      ref: t.ref,
      name: t.name,
      ...(same ? { reuse: same.id } : {}),
      needs: same ? [] : [...t.envKeys, ...t.headerKeys],
      runs: t.transport === "stdio" ? [t.command, ...(t.args ?? [])].join(" ") : (t.url ?? ""),
    };
  });
  const agents = pkg.agents.map((a) => {
    const same = existing.agents.find((e) => e.name === a.name);
    return { ref: a.ref, name: a.name, ...(same ? { reuse: same.id } : {}) };
  });
  const warnings: string[] = [];
  const newTools = tools.filter((t) => !t.reuse);
  if (newTools.some((t) => pkg.tools.find((x) => x.ref === t.ref)?.transport === "stdio")) {
    warnings.push("Este pacote traz ferramentas que rodam programas no seu computador quando um agente as usa. Confira os comandos e só importe de quem você confia.");
  }
  if (pkg.agents.some((a) => a.mode === "auto" && !agents.find((x) => x.ref === a.ref)?.reuse)) {
    warnings.push("Algum agente vem no modo Automático: ele edita arquivos e roda comandos sem perguntar.");
  }
  if (newTools.some((t) => t.needs.length)) warnings.push("Algumas ferramentas precisam de chaves: preencha em Ferramentas depois de importar (até lá, os agentes que as usam não começam).");
  warnings.push(...pipelineWarnings(pkg));
  const merged = pkg.agents.filter((a) => a.lessons.length && agents.find((x) => x.ref === a.ref)?.reuse);
  if (merged.length) {
    warnings.push(`Lições do pacote entram em agentes que você já tem (${merged.map((a) => `"${a.name}"`).join(", ")}) e passam a valer em todo pedido deles. Confira o texto em Lições depois de importar.`);
  }
  return {
    agents,
    tools,
    pipelines: pkg.pipelines.map((p) => ({ name: p.name, steps: Array.isArray(p.graph.nodes) ? (p.graph.nodes as unknown[]).length : 0 })),
    lessons: pkg.agents.reduce((n, a) => n + a.lessons.length, 0) + pkg.pipelines.reduce((n, p) => n + Object.values(p.stepLessons).reduce((m, l) => m + l.length, 0), 0),
    warnings,
  };
}

/**
 * O que os pipelines do pacote rodam sozinhos no seu computador: comandos, verificações com comando próprio, agentes
 * no modo Automático e gatilhos. Mostrado antes de importar (cada comando por extenso, que é o que importa conferir).
 */
function pipelineWarnings(pkg: MalhaPackage): string[] {
  const commands: string[] = [];
  let autoAgents = 0;
  let triggers = 0;
  for (const p of pkg.pipelines) {
    for (const n of (Array.isArray(p.graph.nodes) ? p.graph.nodes : []) as Array<Record<string, unknown>>) {
      if ((n.type === "command" || n.type === "check") && typeof n.command === "string" && n.command.trim()) commands.push(n.command.trim());
      if (n.type === "agent" && n.permissionMode === "auto") autoAgents++;
      if (n.type === "trigger") triggers++;
    }
  }
  const out: string[] = [];
  if (commands.length) {
    const shown = [...new Set(commands)].slice(0, 8).map((c) => `• ${c.length > 160 ? `${c.slice(0, 160)}…` : c}`);
    out.push(`Os pipelines rodam estes comandos no seu computador:\n${shown.join("\n")}${commands.length > 8 ? `\n• … e mais ${commands.length - 8}` : ""}`);
  }
  if (autoAgents) out.push(`${autoAgents === 1 ? "Uma etapa de agente está" : `${autoAgents} etapas de agente estão`} no modo Automático: editam arquivos e rodam comandos sem perguntar.`);
  if (triggers) out.push("Os pipelines têm gatilhos (horário, arquivo ou webhook): depois de ativados, rodam sozinhos.");
  return out;
}

/** O pipeline do pacote com os ids daqui (dos agentes e ferramentas criados ou reaproveitados). */
export function localGraph(p: PackagePipeline, agentId: (ref: string) => string, toolId: (ref: string) => string): Record<string, unknown> {
  const nodes = (p.graph.nodes as Array<Record<string, unknown>>).map((n) => {
    if (n.type !== "agent") return n;
    const out: Record<string, unknown> = { ...n };
    if (typeof n.agentId === "string") out.agentId = agentId(n.agentId);
    if (Array.isArray(n.mcp)) out.mcp = n.mcp.map((t) => toolId(t as string));
    return out;
  });
  return { ...p.graph, nodes };
}

/** Um nome de arquivo seguro a partir do nome do pipeline. */
export function packageFileName(name: string, ext: string): string {
  const base = name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\w\- ]+/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase()
    .slice(0, 60);
  return `${base || "pacote"}${ext}`;
}
