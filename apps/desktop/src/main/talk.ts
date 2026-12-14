import type { Graph } from "@malha/graph-schema";
import { TALK_GRAPH_ID } from "../shared/api";

// O modo Conversa: uma conversa sem projeto e sem ferramentas. O main não confia no grafo que a tela manda: um pedido
// desta conversa só roda se o grafo for exatamente "o chat e uma IA que só escreve".

/** Por que este grafo não pode rodar no modo Conversa (null: pode). */
export function talkGraphProblem(graph: Graph): string | null {
  if (graph.id !== TALK_GRAPH_ID) return "esta conversa é de outro pipeline";
  const agents = graph.nodes.filter((n) => n.type === "agent");
  const others = graph.nodes.filter((n) => n.type !== "agent" && n.type !== "chat");
  if (agents.length !== 1 || others.length || graph.nodes.length !== 2) return "o modo Conversa tem só o chat e uma IA";
  const a = agents[0]!;
  if (a.type !== "agent") return "o modo Conversa tem só o chat e uma IA";
  if (a.allowedTools.length) return "o modo Conversa não usa ferramentas";
  if (a.permissionMode === "auto" || a.permissionMode === "manual") return "o modo Conversa não usa ferramentas";
  if (a.agentId || a.fromAgent || a.mcp?.length || a.actions?.length || a.connectors?.length || a.selfCheck?.length || a.sonar || a.forceAuto || a.provider === "codex") {
    return "o modo Conversa não usa ferramentas nem agentes salvos";
  }
  if (graph.edges.some((e) => e.kind === "call")) return "o modo Conversa não chama outros agentes";
  return null;
}
