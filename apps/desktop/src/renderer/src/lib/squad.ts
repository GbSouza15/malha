import type { AgentProfile } from "@malha/conversation";
import { GRAPH_SCHEMA_VERSION } from "@malha/graph-schema";
import type { Project } from "../../../shared/api";
import { t } from "./i18n";

// O time pronto de cada projeto: Organizador → Dev ⇄ Revisor, atrás de um chat. É o que a tela Conversa usa, sem
// ninguém montar nada no canvas. Se o projeto (ou a área de Agentes) já tem um agente com o papel no nome, ele entra
// no lugar do agente padrão, com o propósito e o modo dele.

export type SquadRole = "org" | "dev" | "rev";

export interface SquadMember {
  role: SquadRole;
  /** O id da etapa no grafo (igual ao papel). */
  nodeId: SquadRole;
  name: string;
  /** Avatar (um objeto do universo, como os agentes salvos). */
  icon: string;
  /** O agente salvo que faz este papel, se houver. */
  agentId?: string;
}

export const squadGraphId = (projectId: string) => `time-${projectId}`;
export const SQUAD_CHAT = "chat";

const ROLE_MATCH: Record<SquadRole, RegExp> = {
  org: /organiz|planej|arquitet/i,
  dev: /\bdev|desenvolv|program/i,
  rev: /revis|review|qa\b/i,
};

const DEFAULT: Record<SquadRole, { name: string; icon: string; prompt: string }> = {
  org: {
    name: t("Organizador"),
    icon: "urano",
    prompt: t(
      "Você organiza o trabalho do time. Leia o pedido, as regras e o projeto e quebre o trabalho em tarefas pequenas e em ordem, cada uma com o que fazer, onde e como verificar. Não escreva código. Se algo mudar o plano e estiver ambíguo, termine com as perguntas para a pessoa.",
    ),
  },
  dev: {
    name: t("Dev"),
    icon: "terra",
    prompt: t(
      "Você é o desenvolvedor do time. Faça as tarefas do Organizador, uma por vez, com testes, seguindo as regras do projeto. Quando o Revisor devolver, corrija só o que ele pediu. No fim, diga em poucas linhas o que mudou, como testou e o que não conseguiu verificar.",
    ),
  },
  rev: {
    name: t("Revisor"),
    icon: "saturno",
    prompt: t(
      "Você revisa o que o Dev entregou contra o pedido, as tarefas do Organizador e as regras do projeto. Aponte problemas concretos, com arquivo, linha e motivo. Aprove só com evidência: teste que passou, métrica ou resultado do SonarQube.",
    ),
  },
};

/** Quem faz cada papel: um agente do projeto, um geral, ou o padrão do Malha. */
export function squadMembers(project: Project, agents: AgentProfile[]): SquadMember[] {
  const ofProject = agents.filter((a) => a.projectId === project.id);
  const general = agents.filter((a) => !a.projectId);
  return (["org", "dev", "rev"] as const).map((role) => {
    const found = ofProject.find((a) => ROLE_MATCH[role].test(a.name)) ?? general.find((a) => ROLE_MATCH[role].test(a.name));
    return found
      ? { role, nodeId: role, name: found.name, icon: found.icon, agentId: found.id }
      : { role, nodeId: role, name: DEFAULT[role].name, icon: DEFAULT[role].icon };
  });
}

/** O pipeline do time, no formato do schema (validado por quem usa). */
export function squadGraph(project: Project, members: SquadMember[]): unknown {
  const node = (m: SquadMember, x: number) => {
    const base = { id: m.nodeId, type: "agent", label: m.name, role: m.name, position: { x, y: 0 } };
    const ownPrompt = m.agentId ? "" : DEFAULT[m.role].prompt;
    // Organizador e Revisor só leem; o Dev edita e pergunta antes de rodar comandos.
    const perms =
      m.role === "dev"
        ? { permissionMode: "manual", allowedTools: ["Read", "Glob", "Grep", "Edit", "Write", "MultiEdit"] }
        : { permissionMode: "dontAsk", allowedTools: ["Read", "Glob", "Grep"] };
    return {
      ...base,
      systemPrompt: ownPrompt,
      ...(m.agentId ? { agentId: m.agentId } : perms),
      ...(m.role === "rev" ? { review: { returnTo: "dev", maxRounds: 3 }, sonar: "analyze" } : {}),
    };
  };
  const [org, dev, rev] = members as [SquadMember, SquadMember, SquadMember];
  return {
    version: GRAPH_SCHEMA_VERSION,
    id: squadGraphId(project.id),
    name: t("Time de {name}", { name: project.name }),
    entry: SQUAD_CHAT,
    nodes: [
      { id: SQUAD_CHAT, type: "chat", label: t("Conversa"), instructions: "", memory: true, readFiles: true, position: { x: -400, y: 0 } },
      node(org, 0),
      node(dev, 380),
      node(rev, 760),
    ],
    edges: [
      { id: "chat-org", from: SQUAD_CHAT, to: "org" },
      { id: "org-dev", from: "org", to: "dev" },
      { id: "dev-rev", from: "dev", to: "rev" },
    ],
    limits: { maxVisitsPerNode: 5 },
  };
}

// ── Regras do time: uma seção do CLAUDE.md do projeto, que todo agente recebe em cada pedido ──

export const RULES_HEADING = "## Regras do time";

/** As regras (itens "- ") da seção de regras do CLAUDE.md. */
export function readRules(md: string): string[] {
  const lines = md.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === RULES_HEADING);
  if (start < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (/^#{1,2}\s/.test(l)) break;
    const m = /^\s*[-*]\s+(.*\S)\s*$/.exec(l);
    if (m) out.push(m[1]!);
  }
  return out;
}

/** O CLAUDE.md com a seção de regras trocada por `rules` (criada no fim, se não existir). */
export function writeRules(md: string, rules: string[]): string {
  const lines = md.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === RULES_HEADING);
  const block = [RULES_HEADING, "", ...rules.map((r) => `- ${r.replace(/\s+/g, " ").trim()}`)];
  if (start < 0) {
    const body = md.replace(/\s+$/, "");
    return `${body ? `${body}\n\n` : ""}${block.join("\n")}\n`;
  }
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^#{1,2}\s/.test(lines[i]!)) {
      end = i;
      break;
    }
  }
  const after = lines.slice(end);
  return [...lines.slice(0, start), ...block, ...(after.length ? ["", ...after] : [])].join("\n").replace(/\n*$/, "\n");
}
