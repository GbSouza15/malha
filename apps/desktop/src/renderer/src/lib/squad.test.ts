import { describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import type { AgentProfile } from "@malha/conversation";
import type { Project } from "../../../shared/api";
import { checkTeam } from "../../../shared/api";
import { LESSONS_HEADING, mentionOf, mentionSuggestions, readRules, readSection, squadGraph, squadOf, teamLessonLines, teamOf, typingAt, writeRules, writeSection } from "./squad";

const project: Project = { id: "p1", name: "Malha Sound", repo: "D:\\malha-sound", icon: "terra", createdAt: "2026-01-01" };
const agent = (id: string, name: string, projectId?: string, purpose = "") =>
  ({ id, name, purpose, provider: "claude", model: null, mode: "ask", web: false, icon: "lua", cwd: "", isolate: false, createdAt: "", ...(projectId ? { projectId } : {}) }) as unknown as AgentProfile;
const edges = (g: ReturnType<typeof parseGraph>) => g.edges.map((e) => `${e.from}>${e.to}${e.kind === "call" ? " (chama)" : ""}`);
const promptOf = (g: ReturnType<typeof parseGraph>, id: string) => {
  const n = g.nodes.find((x) => x.id === id);
  return n?.type === "agent" ? n.systemPrompt : "";
};

describe("time padrão do projeto", () => {
  it("sem agentes salvos: o chat entrega ao Dev, que pode chamar o Organizador e o Revisor", () => {
    const squad = squadOf(project, []);
    expect(squad.custom).toBe(false);
    expect(squad.lead.key).toBe("dev");
    const g = parseGraph(squadGraph(project, squad));
    expect(g.id).toBe("time-p1");
    expect(edges(g)).toEqual(["chat>dev", "dev>org (chama)", "dev>rev (chama)"]);
    const dev = g.nodes.find((n) => n.id === "dev")!;
    expect(dev.type === "agent" && dev.permissionMode).toBe("manual");
    expect(promptOf(g, "dev")).toMatch(/Ajuste o tamanho do trabalho/);
    expect(promptOf(g, "dev")).toMatch(/chame Organizador para dividir/);
    expect(promptOf(g, "dev")).toMatch(/chame Revisor com o pedido/);
    const rev = g.nodes.find((n) => n.id === "rev")!;
    expect(rev.type === "agent" && rev.allowedTools).toEqual(["Read", "Glob", "Grep", "Bash(git diff:*)", "Bash(git status:*)", "Bash(git log:*)"]);
  });

  it("com o Codex como fonte (solo): o Dev trabalha sozinho, sem chamar ninguém nem prometer chamar", () => {
    const g = parseGraph(squadGraph(project, squadOf(project, []), { solo: true }));
    expect(edges(g)).toEqual(["chat>dev"]);
    expect(g.nodes.map((n) => n.id)).toEqual(["chat", "dev"]);
    expect(promptOf(g, "dev")).not.toMatch(/chame/);
    // o Codex não pergunta no meio: o Dev precisa poder editar (dontAsk com Edit vira workspace-write no Codex)
    const dev = g.nodes.find((n) => n.id === "dev")!;
    expect(dev.type === "agent" && dev.permissionMode).toBe("dontAsk");
    expect(dev.type === "agent" && dev.allowedTools).toContain("Edit");
  });

  it("com um líder do Codex (mesmo com o Claude como fonte): ele trabalha sozinho em vez de falhar ao chamar alguém", () => {
    const codexDev = { ...(agent("c1", "Dev", "p1") as object), provider: "codex" } as unknown as AgentProfile;
    const squad = squadOf(project, [codexDev]);
    expect(squad.lead.agentId).toBe("c1");
    const g = parseGraph(squadGraph(project, squad));
    expect(edges(g)).toEqual(["chat>dev"]);
    expect(promptOf(g, "dev")).not.toMatch(/chame/);
  });

  it("um agente do Codex chamado pelo líder do Claude continua no time", () => {
    const codexRev = { ...(agent("c2", "Revisor", "p1") as object), provider: "codex" } as unknown as AgentProfile;
    const g = parseGraph(squadGraph(project, squadOf(project, [codexRev])));
    expect(edges(g)).toEqual(["chat>dev", "dev>org (chama)", "dev>rev (chama)"]);
  });

  it("as Ações do projeto vão só para quem conversa com você", () => {
    const g = parseGraph(squadGraph({ ...project, actions: ["discord-mensagem"] }, squadOf(project, [])));
    const of = (id: string) => g.nodes.find((n) => n.id === id);
    expect(of("dev")).toMatchObject({ actions: ["discord-mensagem"] });
    expect(of("org")).not.toHaveProperty("actions");
    expect(parseGraph(squadGraph(project, squadOf(project, []))).nodes.some((n) => "actions" in n)).toBe(false);
  });

  it("usa os agentes do projeto (ou gerais) pelo papel no nome, com o do projeto primeiro", () => {
    const agents = [agent("g1", "Dev geral"), agent("a1", "Desenvolvedor - UnyraERP", "p1"), agent("a2", "Revisor - UnyraERP", "p1"), agent("x", "Revisor de outro", "p2")];
    const squad = squadOf(project, agents);
    expect(squad.members.map((x) => x.agentId ?? x.name)).toEqual(["a1", "Organizador", "a2"]);
    const g = parseGraph(squadGraph(project, squad));
    // Um agente seu no lugar do Dev continua recebendo o jeito de trabalhar do líder (e fica com o id da etapa)
    expect(g.nodes.find((n) => n.id === "dev")).toMatchObject({ agentId: "a1", label: "Desenvolvedor - UnyraERP" });
    expect(promptOf(g, "dev")).toMatch(/Ajuste o tamanho do trabalho/);
    expect(g.nodes.find((n) => n.id === "rev")).toMatchObject({ agentId: "a2", systemPrompt: "" });
  });
});

describe("time montado no projeto", () => {
  const agents = [agent("seg", "Segurança", "p1", "Procura falhas de segurança no código.\nDetalhes..."), agent("x", "De outro", "p2")];

  it("outro líder: o Organizador conversa e chama o Dev para mudar e o agente salvo quando precisa", () => {
    const squad = squadOf({ ...project, team: { lead: "org", members: ["dev", "org", "agent:seg"] } }, agents);
    expect(squad.custom).toBe(true);
    expect(squad.members.map((m) => m.key)).toEqual(["org", "dev", "agent:seg"]);
    expect(squad.members[2]).toMatchObject({ nodeId: "ag-seg", about: "Procura falhas de segurança no código." });
    const g = parseGraph(squadGraph(project, squad));
    expect(edges(g)).toEqual(["chat>org", "org>dev (chama)", "org>ag-seg (chama)"]);
    const lead = promptOf(g, "org");
    expect(lead).toMatch(/Você é o Organizador do time e conversa direto/);
    expect(lead).toMatch(/- Mudança: chame Dev/);
    expect(lead).not.toMatch(/Mudança pequena: faça/);
    expect(lead).toMatch(/Segurança \(Procura falhas/);
    // O Dev chamado faz e devolve; o agente salvo usa o propósito dele
    expect(promptOf(g, "dev")).toMatch(/Quem conversa com a pessoa chama você/);
    expect(g.nodes.find((n) => n.id === "ag-seg")).toMatchObject({ agentId: "seg", systemPrompt: "" });
  });

  it("agente salvo como líder: recebe o jeito de trabalhar e mantém as permissões dele", () => {
    const squad = squadOf({ ...project, team: { lead: "agent:seg", members: ["agent:seg", "rev"] } }, agents);
    const g = parseGraph(squadGraph(project, squad));
    expect(edges(g)).toEqual(["chat>ag-seg", "ag-seg>rev (chama)"]);
    expect(g.nodes.find((n) => n.id === "ag-seg")).toMatchObject({ agentId: "seg" });
    expect(promptOf(g, "ag-seg")).toMatch(/^Você conversa direto com a pessoa/);
  });

  it("agente apagado sai do time; sem ninguém, volta ao padrão; líder fora do time vira o primeiro", () => {
    expect(squadOf({ ...project, team: { lead: "agent:sumiu", members: ["agent:sumiu", "rev"] } }, agents).lead.key).toBe("rev");
    expect(squadOf({ ...project, team: { lead: "agent:x", members: ["agent:x"] } }, agents).custom).toBe(false);
  });

  it("guarda e valida o time", () => {
    const squad = squadOf({ ...project, team: { lead: "rev", members: ["dev", "rev"] } }, agents);
    expect(teamOf(squad)).toEqual({ lead: "rev", members: ["rev", "dev"] });
    expect(checkTeam({ lead: "dev", members: ["dev", "dev", "org"] })).toEqual({ lead: "dev", members: ["dev", "org"] });
    expect(() => checkTeam({ lead: "org", members: ["dev"] })).toThrow(/precisa estar no time/);
    expect(() => checkTeam({ lead: "dev", members: ["dev", "../x"] })).toThrow(/inválido/);
    expect(() => checkTeam({ lead: "dev", members: [] })).toThrow(/precisa de alguém/);
  });
});

describe("@nome na conversa", () => {
  const squad = squadOf({ ...project, team: { lead: "dev", members: ["dev", "rev", "agent:rs", "agent:r"] } }, [
    agent("rs", "Revisor de segurança", "p1"),
    agent("r", "Ana", "p1"),
  ]);

  it("acha o agente pelo nome (o mais longo primeiro, sem diferenciar acento e maiúscula)", () => {
    expect(mentionOf("oi", squad.members)).toBeNull();
    const a = mentionOf("@revisor de seguranca: olha o login", squad.members);
    expect(a && "member" in a && a.member.key).toBe("agent:rs");
    expect(a && "member" in a && a.rest).toBe("olha o login");
    const b = mentionOf("@Revisor confere isso", squad.members);
    expect(b && "member" in b && [b.member.key, b.rest]).toEqual(["rev", "confere isso"]);
    expect(mentionOf("@Anabela oi", squad.members)).toEqual({ unknown: "Anabela" });
  });

  it("o pedido com @ vai direto para o agente citado, sozinho", () => {
    const rev = squad.members.find((m) => m.key === "rev")!;
    const g = parseGraph(squadGraph(project, squad, { to: rev }));
    expect(edges(g)).toEqual(["chat>rev"]);
    expect(promptOf(g, "rev")).toMatch(/escreveu direto para você/);
    // Citar o próprio líder é um pedido normal
    const dev = squad.members.find((m) => m.key === "dev")!;
    expect(edges(parseGraph(squadGraph(project, squad, { to: dev })))).toEqual(["chat>dev", "dev>rev (chama)", "dev>ag-rs (chama)", "dev>ag-r (chama)"]);
  });

  it("@ com cara de arquivo no começo não é um agente desconhecido", () => {
    expect(mentionOf("@src/app.ts explica isso", squad.members)).toBeNull();
    expect(mentionOf("@README.md resume", squad.members)).toBeNull();
  });

  it("entende o que está sendo digitado no fim: comando, @ no começo ou @ no meio", () => {
    expect(typingAt("/re")).toEqual({ kind: "command", query: "re" });
    expect(typingAt("/regra x")).toBeNull();
    expect(typingAt("@rev")).toEqual({ kind: "mention", query: "rev", start: 0, atStart: true });
    expect(typingAt("olha o @src/sl")).toEqual({ kind: "mention", query: "src/sl", start: 7, atStart: false });
    expect(typingAt("email@x")).toBeNull();
    expect(typingAt("@rev oi")).toBeNull();
  });

  it("sugere nomes enquanto você digita depois do @", () => {
    expect(mentionSuggestions("@rev", squad.members).map((m) => m.name)).toEqual(["Revisor", "Revisor de segurança"]);
    expect(mentionSuggestions("@seg", squad.members).map((m) => m.name)).toEqual(["Revisor de segurança"]);
    expect(mentionSuggestions("@rev oi", squad.members)).toEqual([]);
  });
});

describe("regras do time no CLAUDE.md", () => {
  it("cria a seção no fim e lê de volta", () => {
    const md = writeRules("# Projeto\n\nTexto.\n", ["blocos de 10 ms"]);
    expect(md).toBe("# Projeto\n\nTexto.\n\n## Regras do time\n\n- blocos de 10 ms\n");
    expect(readRules(md)).toEqual(["blocos de 10 ms"]);
  });

  it("troca só a seção, mantendo o que vem depois", () => {
    const md = "# P\n\n## Regras do time\n\n- a\n- b\n\n## Etapas\n1. x\n";
    const next = writeRules(md, ["a", "c"]);
    expect(readRules(next)).toEqual(["a", "c"]);
    expect(next).toContain("## Etapas\n1. x");
    expect(readRules("# sem regras")).toEqual([]);
  });
});

describe("lições do time no CLAUDE.md", () => {
  it("uma linha por lição ligada, com o nome de quem aprendeu, sem repetir", () => {
    const lessons: Record<string, { text: string; enabled: boolean }[]> = {
      dev: [
        { text: "nunca use any", enabled: true },
        { text: "nunca  use any", enabled: true },
        { text: "desligada", enabled: false },
      ],
      reviewer: [{ text: "confira os testes\nantes", enabled: true }],
    };
    const lines = teamLessonLines([{ name: "Dev", nodeId: "dev" }, { name: "Revisor", nodeId: "reviewer" }, { name: "Sem", nodeId: "x" }], (id) => lessons[id] ?? []);
    expect(lines).toEqual(["Dev: nunca use any", "Revisor: confira os testes antes"]);
  });
  it("a seção de lições convive com a de regras", () => {
    const md = writeSection(writeRules("# P\n", ["a"]), LESSONS_HEADING, ["Dev: b"]);
    expect(readRules(md)).toEqual(["a"]);
    expect(readSection(md, LESSONS_HEADING)).toEqual(["Dev: b"]);
    expect(readRules(writeSection(md, LESSONS_HEADING, ["Dev: c"]))).toEqual(["a"]);
  });
});
