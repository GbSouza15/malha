import { resolve, sep } from "node:path";
import { git } from "@malha/engine";
import type { Graph } from "@malha/graph-schema";
import type { Project } from "../shared/api";

// Projetos: um espaço de trabalho por aplicação (o repositório dela e o que é dela). O que roda dentro da pasta do
// projeto é do projeto; cada agente que trabalha ali recebe a memória do projeto (o resumo que o mapeador escreveu
// e você pode editar). A memória fica só no Malha, não no repositório.

/** Quanto da memória vai para cada agente (o resto é cortado, com aviso). */
export const MEMORY_LIMIT = 12_000;

const norm = (p: string) => {
  const r = resolve(p);
  return process.platform === "win32" ? r.toLowerCase() : r;
};

/** O projeto cuja pasta contém `path` (o mais específico, se um estiver dentro do outro). */
export function projectOfPath<T extends Pick<Project, "repo">>(projects: T[], path: string): T | undefined {
  const target = norm(path);
  let best: T | undefined;
  for (const p of projects) {
    if (!p.repo) continue;
    const root = norm(p.repo);
    if (target === root || target.startsWith(root.endsWith(sep) ? root : root + sep)) {
      if (!best || norm(best.repo).length < root.length) best = p;
    }
  }
  return best;
}

/** Entrega a memória do projeto a cada agente do pipeline (no fim das instruções dele). */
export function withProjectMemory(graph: Graph, project: Pick<Project, "name" | "memory">): Graph {
  const memory = project.memory?.trim();
  if (!memory) return graph;
  const text = memory.length > MEMORY_LIMIT ? `${memory.slice(0, MEMORY_LIMIT)}\n\n(… a memória continua, mas foi cortada aqui)` : memory;
  const block = `\n\n# Sobre o projeto "${project.name}" (memória do Malha)\nUse isto para se orientar; se algo aqui estiver desatualizado, confie no código.\n\n${text}`;
  return {
    ...graph,
    nodes: graph.nodes.map((n) => (n.type === "agent" ? { ...n, systemPrompt: n.systemPrompt + block } : n)),
  };
}

export const MAPPER_GRAPH_ID = "malha-mapear-projeto";
export const MAPPER_NODE = "mapeador";

/** O pipeline do mapeador: só lê o repositório e devolve o resumo em Markdown. */
export function mapperGraph(): unknown {
  return {
    version: 1,
    id: MAPPER_GRAPH_ID,
    name: "Mapear o projeto",
    entry: MAPPER_NODE,
    limits: { maxVisitsPerNode: 1, maxBudgetUsd: 2 },
    nodes: [
      {
        id: MAPPER_NODE,
        type: "agent",
        label: "Mapeador",
        role: "engenheiro que mapeia repositórios para outros agentes",
        systemPrompt: [
          "Você lê o repositório da pasta atual e escreve a memória do projeto: o resumo que outros agentes vão receber antes de trabalhar aqui.",
          "Seja concreto e curto (no máximo umas 120 linhas). Use estes títulos, em Markdown:",
          "## O que é (2 a 4 linhas)",
          "## Tecnologias (linguagens, frameworks, versões que importam)",
          "## Estrutura (as pastas e arquivos principais e o papel de cada um)",
          "## Comandos (instalar, rodar, testar, lint, build: os comandos exatos que existem no projeto)",
          "## Convenções (estilo, nomes, padrões de código e de testes que o projeto segue)",
          "## Cuidados (o que não mexer, armadilhas, segredos e onde ficam as configurações)",
          "Não invente: se não encontrou algo, diga que não encontrou. Não altere nenhum arquivo. Responda só com o Markdown.",
        ].join("\n"),
        allowedTools: ["Read", "Glob", "Grep"],
        permissionMode: "dontAsk",
      },
    ],
    edges: [],
  };
}

/** O pedido do mapeador: da primeira vez, ler tudo; depois, atualizar a partir do que mudou. */
export async function mapperTask(project: Project): Promise<string> {
  const previous = project.memory?.trim();
  if (!previous) return `Mapeie o projeto "${project.name}" (a pasta atual) e escreva a memória dele.`;
  let changes = "";
  if (project.memoryHead) {
    const log = await git(project.repo, ["log", "--oneline", "--no-decorate", "-n", "60", `${project.memoryHead}..HEAD`]);
    const stat = await git(project.repo, ["diff", "--stat", project.memoryHead, "HEAD"]);
    if (log.code === 0) changes = `\n\n# O que mudou desde a última memória\n## Commits\n${log.stdout.trim() || "(nenhum)"}\n## Arquivos\n${stat.stdout.trim().split("\n").slice(-40).join("\n")}`;
  }
  return `Atualize a memória do projeto "${project.name}". Mantenha o que continua certo, corrija o que mudou e acrescente o que é novo. Confira no código antes de mudar.\n\n# Memória atual\n${previous}${changes}`;
}

/** Quantos commits o repositório andou desde a memória (null se não for git ou não houver memória). */
export async function commitsSinceMemory(project: Pick<Project, "repo" | "memoryHead">): Promise<number | null> {
  if (!project.memoryHead) return null;
  const r = await git(project.repo, ["rev-list", "--count", `${project.memoryHead}..HEAD`]);
  return r.code === 0 ? Number(r.stdout.trim()) || 0 : null;
}

export async function headOf(repo: string): Promise<string | undefined> {
  const r = await git(repo, ["rev-parse", "HEAD"]).catch(() => null);
  return r && r.code === 0 ? r.stdout.trim() : undefined;
}
