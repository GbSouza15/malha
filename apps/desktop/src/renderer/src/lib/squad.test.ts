import { describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import type { AgentProfile } from "@malha/conversation";
import type { Project } from "../../../shared/api";
import { checkTeam } from "../../../shared/api";
import { builtinMember, LESSONS_HEADING, mentionOf, mentionSuggestions, readRules, readSection, setAiName, squadGraph, squadOf, teamLessonLines, teamOf, typingAt, writeRules, writeSection } from "./squad";

const project: Project = { id: "p1", name: "Malha Sound", repo: "D:\\malha-sound", icon: "terra", createdAt: "2026-01-01" };
const agent = (id: string, name: string, projectId?: string, purpose = "") =>
  ({ id, name, purpose, provider: "claude", model: null, mode: "ask", web: false, icon: "lua", cwd: "", isolate: false, createdAt: "", ...(projectId ? { projectId } : {}) }) as unknown as AgentProfile;
const edges = (g: ReturnType<typeof parseGraph>) => g.edges.map((e) => `${e.from}>${e.to}${e.kind === "call" ? " (chama)" : ""}`);
const promptOf = (g: ReturnType<typeof parseGraph>, id: string) => {
  const n = g.nodes.find((x) => x.id === id);
  return n?.type === "agent" ? n.systemPrompt : "";
};

describe("time padrão do projeto (nenhum agente pronto)", () => {
  it("sem agentes salvos: o chat entrega à IA direto, que trabalha sozinha", () => {
    const squad = squadOf(project, []);
    expect(squad.custom).toBe(false);
    expect(squad.lead.key).toBe("dev");
    expect(squad.members.map((m) => m.name)).toEqual(["Claude"]);
    const g = parseGraph(squadGraph(project, squad));
    expect(g.id).toBe("time-p1");
    expect(edges(g)).toEqual(["chat>dev"]);
    const dev = g.nodes.find((n) => n.id === "dev")!;
    expect(dev.type === "agent" && dev.permissionMode).toBe("manual");
    expect(promptOf(g, "dev")).toMatch(/^Você conversa direto com a pessoa/);
    expect(promptOf(g, "dev")).toMatch(/Ajuste o tamanho do trabalho/);
    expect(promptOf(g, "dev")).not.toMatch(/chame|Organizador|Revisor|Dev do time/);
  });

  it("com o Codex como fonte (solo): a IA se chama Codex e pode editar sem perguntar no meio", () => {
    setAiName("codex");
    try {
      const squad = squadOf(project, []);
      expect(squad.lead.name).toBe("Codex");
      const g = parseGraph(squadGraph(project, squad, { solo: true }));
      expect(g.nodes.map((n) => n.id)).toEqual(["chat", "dev"]);
      const dev = g.nodes.find((n) => n.id === "dev")!;
      expect(dev.type === "agent" && dev.permissionMode).toBe("dontAsk");
      expect(dev.type === "agent" && dev.allowedTools).toContain("Edit");
    } finally {
      setAiName("claude-code");
    }
  });

  it("os agentes criados para o projeto entram no time; os gerais e os de outro projeto, não", () => {
    const agents = [agent("g1", "Dev geral"), agent("a1", "Revisor - Loja", "p1"), agent("x", "De outro", "p2")];
    const squad = squadOf(project, agents);
    expect(squad.members.map((m) => m.agentId ?? m.key)).toEqual(["dev", "a1"]);
    const g = parseGraph(squadGraph(project, squad));
    expect(edges(g)).toEqual(["chat>dev", "dev>ag-a1 (chama)"]);
    expect(promptOf(g, "dev")).toMatch(/Revisor - Loja/);
    // O agente salvo usa o propósito dele, mesmo com "Revisor" no nome (nenhum papel pronto)
    expect(g.nodes.find((n) => n.id === "ag-a1")).toMatchObject({ agentId: "a1", systemPrompt: "" });
  });

  it("um agente do Codex chamado pela IA do Claude continua no time", () => {
    const codex = { ...(agent("c2", "Testes", "p1") as object), provider: "codex" } as unknown as AgentProfile;
    expect(edges(parseGraph(squadGraph(project, squadOf(project, [codex]))))).toEqual(["chat>dev", "dev>ag-c2 (chama)"]);
  });

  it("as Ações do projeto vão só para quem conversa com você", () => {
    const g = parseGraph(squadGraph({ ...project, actions: ["discord-mensagem"] }, squadOf(project, [agent("a1", "Testes", "p1")])));
    const of = (id: string) => g.nodes.find((n) => n.id === id);
    expect(of("dev")).toMatchObject({ actions: ["discord-mensagem"] });
    expect(of("ag-a1")).not.toHaveProperty("actions");
    expect(parseGraph(squadGraph(project, squadOf(project, []))).nodes.some((n) => "actions" in n)).toBe(false);
  });
});

describe("time montado no projeto", () => {
  const agents = [agent("seg", "Segurança", "p1", "Procura falhas de segurança no código.\nDetalhes..."), agent("x", "De outro", "p2")];

  it("a IA conversa e chama o agente salvo quando precisa", () => {
    const squad = squadOf({ ...project, team: { lead: "dev", members: ["dev", "agent:seg"] } }, agents);
    expect(squad.custom).toBe(true);
    expect(squad.members[1]).toMatchObject({ nodeId: "ag-seg", about: "Procura falhas de segurança no código." });
    const g = parseGraph(squadGraph(project, squad));
    expect(edges(g)).toEqual(["chat>dev", "dev>ag-seg (chama)"]);
    expect(promptOf(g, "dev")).toContain("- Segurança: Procura falhas de segurança no código.");
    expect(g.nodes.find((n) => n.id === "ag-seg")).toMatchObject({ agentId: "seg", systemPrompt: "" });
    // "Faz sozinho": o jeito antigo, com o time numa linha.
    const solo = parseGraph(squadGraph({ ...project, work: { mode: "solo" } }, squad));
    expect(promptOf(solo, "dev")).toMatch(/Segurança \(Procura falhas/);
  });

  it("agente salvo como líder: recebe o jeito de trabalhar, mantém as permissões e chama a IA para mudar", () => {
    const squad = squadOf({ ...project, team: { lead: "agent:seg", members: ["agent:seg", "dev"] } }, agents);
    const g = parseGraph(squadGraph(project, squad));
    expect(edges(g)).toEqual(["chat>ag-seg", "ag-seg>dev (chama)"]);
    expect(g.nodes.find((n) => n.id === "ag-seg")).toMatchObject({ agentId: "seg" });
    expect(promptOf(g, "ag-seg")).toMatch(/^Você conversa direto com a pessoa/);
    expect(promptOf(g, "dev")).toMatch(/^Quem conversa com a pessoa chama você/);
  });

  it("times antigos: Organizador e Revisor prontos saem; agente apagado sai; sem ninguém, volta ao padrão", () => {
    const old = squadOf({ ...project, team: { lead: "org", members: ["org", "dev", "rev", "agent:seg"] } }, agents);
    expect(old.members.map((m) => m.key)).toEqual(["dev", "agent:seg"]);
    expect(squadOf({ ...project, team: { lead: "agent:sumiu", members: ["agent:sumiu", "agent:seg"] } }, agents).lead.key).toBe("agent:seg");
    expect(squadOf({ ...project, team: { lead: "rev", members: ["rev"] } }, agents).custom).toBe(false);
  });

  it("guarda e valida o time", () => {
    const squad = squadOf({ ...project, team: { lead: "agent:seg", members: ["dev", "agent:seg"] } }, agents);
    expect(teamOf(squad)).toEqual({ lead: "agent:seg", members: ["agent:seg", "dev"] });
    expect(checkTeam({ lead: "dev", members: ["dev", "dev", "org"] })).toEqual({ lead: "dev", members: ["dev", "org"] });
    expect(() => checkTeam({ lead: "org", members: ["dev"] })).toThrow(/precisa estar no time/);
    expect(() => checkTeam({ lead: "dev", members: ["dev", "../x"] })).toThrow(/inválido/);
    expect(() => checkTeam({ lead: "dev", members: [] })).toThrow(/precisa de alguém/);
  });
});

describe("revisão de PR", () => {
  it("usa o revisor do Malha, só de leitura, mesmo sem ele no time", () => {
    const squad = squadOf(project, []);
    const g = parseGraph(squadGraph(project, squad, { to: builtinMember("rev") }));
    expect(edges(g)).toEqual(["chat>rev"]);
    const rev = g.nodes.find((n) => n.id === "rev")!;
    expect(rev.type === "agent" && rev.allowedTools).toEqual(["Read", "Glob", "Grep", "Bash(git diff:*)", "Bash(git status:*)", "Bash(git log:*)"]);
    expect(rev).toMatchObject({ sonar: "analyze" });
  });
});

describe("@nome na conversa", () => {
  const squad = squadOf({ ...project, team: { lead: "dev", members: ["dev", "agent:rv", "agent:rs", "agent:r"] } }, [
    agent("rv", "Revisor", "p1"),
    agent("rs", "Revisor de segurança", "p1"),
    agent("r", "Ana", "p1"),
  ]);

  it("acha o agente pelo nome (o mais longo primeiro, sem diferenciar acento e maiúscula)", () => {
    expect(mentionOf("oi", squad.members)).toBeNull();
    const a = mentionOf("@revisor de seguranca: olha o login", squad.members);
    expect(a && "member" in a && a.member.key).toBe("agent:rs");
    expect(a && "member" in a && a.rest).toBe("olha o login");
    const b = mentionOf("@Revisor confere isso", squad.members);
    expect(b && "member" in b && [b.member.key, b.rest]).toEqual(["agent:rv", "confere isso"]);
    expect(mentionOf("@Anabela oi", squad.members)).toEqual({ unknown: "Anabela" });
  });

  it("o pedido com @ vai direto para o agente citado, sozinho", () => {
    const rv = squad.members.find((m) => m.key === "agent:rv")!;
    const g = parseGraph(squadGraph(project, squad, { to: rv }));
    expect(edges(g)).toEqual(["chat>ag-rv"]);
    expect(promptOf(g, "ag-rv")).toMatch(/escreveu direto para você/);
    // Citar o próprio líder é um pedido normal
    const dev = squad.members.find((m) => m.key === "dev")!;
    expect(edges(parseGraph(squadGraph(project, squad, { to: dev })))).toEqual(["chat>dev", "dev>ag-rv (chama)", "dev>ag-rs (chama)", "dev>ag-r (chama)"]);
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

describe("como o time trabalha (Time do projeto)", () => {
  const helpers = [agent("a1", "Dev", "p1", "Implementa as mudanças."), agent("a2", "Revisor de código", "p1", "Revisa cada mudança.")];
  const lead = (g: ReturnType<typeof parseGraph>) => g.nodes.find((n) => n.id === "dev")!;

  it("com agentes no time, o padrão é distribuir: o Claude coordena e cada um vem com o “quando chamar”", () => {
    const p: Project = { ...project, work: { when: { "agent:a2": "no fim de cada mudança, antes de responder" } } };
    const g = parseGraph(squadGraph(p, squadOf(p, helpers)));
    const prompt = promptOf(g, "dev");
    expect(prompt).toMatch(/coordena o time/);
    expect(prompt).toContain("- Dev: Implementa as mudanças.");
    expect(prompt).toContain("- Revisor de código: no fim de cada mudança, antes de responder");
    expect(prompt).not.toMatch(/Faça você mesmo o trabalho/);
  });

  it("“Faz sozinho”: o jeito de antes, com o time a um @nome", () => {
    const p: Project = { ...project, work: { mode: "solo" } };
    expect(promptOf(parseGraph(squadGraph(p, squadOf(p, helpers))), "dev")).not.toMatch(/coordena o time/);
  });

  it("Automático: o Claude não pergunta e os agentes que perguntam passam a não perguntar", () => {
    const p: Project = { ...project, work: { permission: "auto" } };
    const g = parseGraph(squadGraph(p, squadOf(p, helpers)));
    expect(lead(g)).toMatchObject({ permissionMode: "auto", allowedTools: [] });
    expect(g.nodes.find((n) => n.id === "ag-a1")).toMatchObject({ agentId: "a1", forceAuto: true });
  });

  it("sem Automático: continua perguntando antes de comandos e os agentes ficam como estão", () => {
    const g = parseGraph(squadGraph(project, squadOf(project, helpers)));
    expect(lead(g)).toMatchObject({ permissionMode: "manual" });
    expect(g.nodes.find((n) => n.id === "ag-a1")).not.toHaveProperty("forceAuto");
  });

  it("conferir sozinho: o Claude ganha as conferências e o pedido de usar antes de responder (no máximo 2 voltas)", () => {
    const p: Project = { ...project, work: { sonar: true, zap: true } };
    const g = parseGraph(squadGraph(p, squadOf(p, helpers)));
    expect(lead(g)).toMatchObject({ selfCheck: ["sonar", "zap"] });
    expect(promptOf(g, "dev")).toMatch(/conferir_codigo.*conferir_app.*No máximo 2 voltas/s);
    // Sozinho, sem time, também confere.
    const solo = parseGraph(squadGraph(p, squadOf(p, [])));
    expect(lead(solo)).toMatchObject({ selfCheck: ["sonar", "zap"] });
    expect(promptOf(solo, "dev")).toMatch(/conferir_codigo/);
  });

  it("falando direto com um agente, ninguém confere sozinho", () => {
    const p: Project = { ...project, work: { sonar: true } };
    const squad = squadOf(p, helpers);
    const g = parseGraph(squadGraph(p, squad, { to: squad.members.find((m) => m.key === "agent:a1")! }));
    expect(g.nodes.some((n) => n.type === "agent" && n.selfCheck)).toBe(false);
  });
});

describe("passagens entre agentes", () => {
  const agents = [agent("t1", "Testes", "p1"), agent("s1", "Segurança", "p1"), agent("r1", "Revisor", "p1")];
  it("desligadas: só quem conversa com você chama (como sempre)", () => {
    const g = parseGraph(squadGraph(project, squadOf(project, agents)));
    expect(edges(g).filter((e) => e.startsWith("ag-"))).toEqual([]);
    expect(g.limits.maxHandoffs).toBeUndefined();
  });

  it("ligadas: cada ajudante passa para quem a regra deixa, com o limite por pedido", () => {
    const p = { ...project, work: { handoffs: { pass: { "agent:t1": ["agent:s1", "agent:r1", "dev"], "agent:r1": [] }, max: 3 } } };
    const g = parseGraph(squadGraph(p, squadOf(p, agents)));
    // O líder (dev) não entra como destino de passagem: ele já está esperando na fila.
    expect(edges(g).filter((e) => e.startsWith("ag-"))).toEqual(["ag-t1>ag-s1 (chama)", "ag-t1>ag-r1 (chama)"]);
    expect(g.limits.maxHandoffs).toBe(3);
    expect(promptOf(g, "ag-t1")).toMatch(/passe para ela/);
    expect(promptOf(g, "ag-r1")).toBe("");
  });

  it("falando direto com um agente (@nome), nada de passagens", () => {
    const p = { ...project, work: { handoffs: { pass: { "agent:t1": ["agent:s1"] } } } };
    const squad = squadOf(p, agents);
    const g = parseGraph(squadGraph(p, squad, { to: squad.members.find((m) => m.agentId === "t1")! }));
    expect(edges(g).some((e) => e.includes("passa"))).toBe(false);
    expect(g.limits.maxHandoffs).toBeUndefined();
  });

  it("a regra gravada é conferida: chave estranha ou limite fora de 1 a 20 é recusado", async () => {
    const { checkWork } = await import("../../../shared/api");
    expect(checkWork({ handoffs: { pass: { "agent:t1": ["agent:t1", "agent:s1", "agent:s1"] }, max: 4 } })).toEqual({ handoffs: { pass: { "agent:t1": ["agent:s1"] } } });
    expect(checkWork({ handoffs: { pass: { "agent:t1": [] } } })).toEqual({});
    expect(() => checkWork({ handoffs: { pass: { "x y": ["dev"] } } })).toThrow();
    expect(() => checkWork({ handoffs: { pass: { "agent:t1": ["dev"] }, max: 50 } })).toThrow();
  });
});

describe("pipeline de uma tarefa agendada", () => {
  it("etapas em ordem, aprovação e quem fez a primeira faz o aprovado; quem edita no Automático", async () => {
    const { scheduledGraph } = await import("./squad");
    const squad = squadOf(project, [agent("r1", "Revisor", "p1")]);
    const g = parseGraph(scheduledGraph(project, squad, { id: "abc12345", name: "Deps", steps: [{ member: "dev", text: "atualize" }, { member: "agent:r1", text: "revise" }], approval: "abrir o PR" }));
    expect(g.id).toBe("agendada-abc12345");
    expect(edges(g)).toEqual(["etapa-1>etapa-2", "etapa-2>aprovacao", "aprovacao>depois", "depois>fim"]);
    const first = g.nodes.find((n) => n.id === "etapa-1")!;
    expect(first.type === "agent" && first.permissionMode).toBe("auto");
    expect(promptOf(g, "etapa-1")).toMatch(/etapa 1 de 2/);
    expect(promptOf(g, "etapa-1")).toMatch(/Faça só isto: atualize/);
    expect(g.nodes.find((n) => n.id === "etapa-2")).toMatchObject({ agentId: "r1", forceAuto: true });
    expect(promptOf(g, "depois")).toMatch(/aprovou: abrir o PR/);
  });

  it("sem aprovação: a última etapa vai direto ao fim", async () => {
    const { scheduledGraph } = await import("./squad");
    const g = parseGraph(scheduledGraph(project, squadOf(project, []), { id: "abc12345", name: "x", steps: [{ member: "dev", text: "a" }], approval: " " }));
    expect(edges(g)).toEqual(["etapa-1>fim"]);
  });
});
