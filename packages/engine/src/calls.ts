import type { AgentNode, ChatNode, Graph, GraphNode } from "@malha/graph-schema";
import { MAX_PATCH_CHARS } from "./workspace.js";
import type { NodeChanges } from "./types.js";

// Ligações "pode chamar": um agente (ou o chat, como coordenador) ganha uma ferramenta por bloco que ele pode
// chamar. Aqui ficam as partes puras: nome e descrição da ferramenta, o texto que volta para quem chamou e o
// agente coordenador do chat.

const MAX_RESULT_CHARS = 6000;

/** "chamar_revisor": nome de ferramenta válido (letras, números, _ e -; até 64). */
export function callToolName(node: Pick<GraphNode, "id">): string {
  return `chamar_${node.id.replace(/[^A-Za-z0-9_-]+/g, "_")}`.slice(0, 64);
}

const nameOf = (n: GraphNode) => n.label?.trim() || n.id;

const firstLines = (s: string, max = 300) => {
  const t = s.trim().replace(/\s+/g, " ");
  return t.length > max ? `${t.slice(0, max)}…` : t;
};

/** Para onde o fluxo sempre segue depois de `id` (ligações comuns), para quem chama saber das regras. */
export function alwaysAfter(graph: Pick<Graph, "nodes" | "edges">, id: string): string[] {
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const seen = new Set<string>([id]);
  const out: string[] = [];
  const queue = [id];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const e of graph.edges) {
      if (e.kind === "call" || e.from !== cur || e.condition || seen.has(e.to)) continue;
      const n = nodes.get(e.to);
      if (!n || n.type === "end" || n.type === "chat") continue;
      seen.add(e.to);
      out.push(nameOf(n));
      queue.push(e.to);
    }
  }
  return out;
}

/** O que a ferramenta faz, do ponto de vista de quem chama. */
export function describeCallee(target: GraphNode, graph: Pick<Graph, "nodes" | "edges">): string {
  let what: string;
  switch (target.type) {
    case "agent":
      what = `${nameOf(target)} (${target.role}).${target.systemPrompt.trim() ? ` ${firstLines(target.systemPrompt)}` : ""}`;
      break;
    case "check":
      what = `${nameOf(target)}: roda as verificações do projeto (${target.checks.map((c) => c.label || c.kind).join(", ")}) e compara com antes das mudanças.`;
      break;
    case "command":
      what = `${nameOf(target)}: roda o comando \`${target.command}\` na pasta do projeto.`;
      break;
    case "gate":
      what = `${nameOf(target)}: pede a aprovação de uma pessoa${target.prompt ? ` ("${firstLines(target.prompt, 160)}")` : ""}.`;
      break;
    default:
      what = nameOf(target);
  }
  const after = alwaysAfter(graph, target.id);
  const rule = after.length ? ` Depois dele, o trabalho sempre passa por: ${after.join(" → ")}.` : "";
  return `Chama ${what}${rule} Escreva no pedido tudo o que ele precisa saber; o resultado volta para você.`;
}

/** O resultado de uma chamada, em texto, para o agente que chamou. */
export function callResultText(target: GraphNode, output: unknown): string {
  const cap = (s: string) => (s.length > MAX_RESULT_CHARS ? `${s.slice(0, MAX_RESULT_CHARS)}…` : s);
  if (output === undefined || output === null) return `${nameOf(target)} terminou.`;
  if (typeof output !== "object") return cap(String(output));
  const o = output as Record<string, unknown>;
  if (typeof o.text === "string" && Object.keys(o).length === 1) return cap(o.text);
  if (typeof o.resumo === "string") {
    const problemas = Array.isArray(o.problemas) && o.problemas.length ? `\nProblemas:\n${o.problemas.map((p) => `- ${String(p)}`).join("\n")}` : "";
    return cap(`${o.passou === false ? "Reprovou." : "Passou."}\n${o.resumo}${problemas}`);
  }
  if (typeof o.exitCode === "number" || o.exitCode === null) {
    const out = typeof o.stdout === "string" && o.stdout.trim() ? o.stdout : typeof o.stderr === "string" ? o.stderr : "";
    return cap(`${o.ok ? "Terminou sem erro" : `Falhou (código ${String(o.exitCode)})`}.${out.trim() ? `\n${out.trim().slice(-3000)}` : ""}`);
  }
  if (typeof o.approved === "boolean") {
    return `${o.approved ? "Aprovado" : "Reprovado"}${typeof o.comment === "string" && o.comment ? `: ${o.comment}` : ""}.`;
  }
  return cap(JSON.stringify(output, null, 2));
}

/** Ferramentas que o coordenador pode usar além da equipe: ler o projeto para responder perguntas. */
const READ_TOOLS = ["Read", "Glob", "Grep"];

/** O chat com equipe vira um agente cujas ferramentas são os blocos que ele pode chamar. */
export function coordinatorNode(chat: ChatNode, team: GraphNode[], graph: Pick<Graph, "nodes" | "edges">): AgentNode {
  const lines = team.map((t) => `- ${callToolName(t)}: ${describeCallee(t, graph)}`);
  const prompt = [
    "Você atende uma pessoa numa conversa e coordena uma equipe. Cada membro da equipe é uma ferramenta sua.",
    "Quem você chama não vê esta conversa: mande no pedido tudo o que ele precisa saber.",
    "Equipe:",
    ...lines,
    chat.readFiles
      ? "Se for só uma pergunta que dá para responder lendo o projeto, responda direto, sem chamar ninguém."
      : "Você não lê os arquivos do projeto: para saber algo do código, chame alguém da equipe.",
    "Depois de chamar a equipe, conte à pessoa em poucas linhas o que foi feito e o resultado. Não invente o que não foi feito.",
    ...(chat.instructions.trim() ? ["", "Instruções da pessoa para esta conversa:", chat.instructions.trim()] : []),
  ].join("\n");
  return {
    type: "agent",
    id: chat.id,
    label: chat.label,
    position: chat.position,
    role: "coordenador da conversa",
    systemPrompt: prompt,
    model: chat.model,
    ...(chat.effort ? { effort: chat.effort } : {}),
    allowedTools: chat.readFiles ? READ_TOOLS : [],
    permissionMode: "dontAsk",
    memory: chat.memory,
  };
}

/** Junta as mudanças de vários trechos de um nó (quem chamou, antes e depois de cada chamada). */
export function mergeChanges(parts: Array<NodeChanges | null | undefined>): NodeChanges | undefined {
  const list = parts.filter((p): p is NodeChanges => !!p);
  if (list.length === 0) return undefined;
  if (list.length === 1) return list[0];
  const files = new Map<string, NodeChanges["files"][number]>();
  for (const p of list) {
    for (const f of p.files) {
      const prev = files.get(f.path);
      files.set(f.path, prev ? { path: f.path, additions: prev.additions + f.additions, deletions: prev.deletions + f.deletions, binary: prev.binary || f.binary } : { ...f });
    }
  }
  const all = [...files.values()];
  let patch = list.map((p) => p.patch).join("");
  const truncated = list.some((p) => p.truncated) || patch.length > MAX_PATCH_CHARS;
  if (patch.length > MAX_PATCH_CHARS) patch = patch.slice(0, MAX_PATCH_CHARS);
  return {
    files: all,
    additions: all.reduce((s, f) => s + f.additions, 0),
    deletions: all.reduce((s, f) => s + f.deletions, 0),
    patch,
    truncated,
  };
}
