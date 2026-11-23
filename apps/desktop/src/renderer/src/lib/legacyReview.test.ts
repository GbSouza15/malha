import { describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import { upgradeLegacyReviews } from "./legacyReview";

// O pipeline UnyraERP como foi desenhado à mão: revisor com perguntas → Decisão → (não) dev / (senão) Fim.
const unyra = () => parseGraph({"version":1,"id":"unyra-dev-revisao","name":"UnyraERP - Planejar, desenvolver e revisar","entry":"chat","nodes":[{"id":"organizador","label":"Organizador de Ideias - UnyraERP","type":"agent","role":"Organizador de Ideias - UnyraERP","systemPrompt":"...","allowedTools":["Read","Glob","Grep"],"permissionMode":"manual","agentId":"a-organizador","approval":true},{"id":"desenvolvedor","label":"Desenvolvedor - UnyraERP","type":"agent","role":"Desenvolvedor - UnyraERP","systemPrompt":"...","allowedTools":["Read","Glob","Grep"],"permissionMode":"manual","agentId":"a-desenvolvedor"},{"id":"revisor","label":"Revisor - UnyraERP","type":"agent","role":"Revisor - UnyraERP","systemPrompt":"...","allowedTools":["Read","Glob","Grep"],"permissionMode":"manual","outputSchema":{"type":"object","properties":{"aprovado":{"type":"boolean","description":"true só se o Quality Gate passou e todos os critérios de aceite foram atendidos"},"relatorio":{"type":"string","description":"Relatório completo em markdown (CASO A ou CASO B)"},"comando_desenvolvedor":{"type":"string","description":"Bloco '## MODO CORREÇÃO' para o Desenvolvedor; vazio se aprovado"}},"required":["aprovado","relatorio","comando_desenvolvedor"],"additionalProperties":false},"agentId":"a-revisor","approval":true},{"id":"decisao","label":"Revisão aprovada?","type":"router"},{"id":"fim","label":"Fim","type":"end","outcome":"success"},{"id":"chat","label":"Chat","type":"chat","instructions":"","memory":true,"readFiles":true}],"edges":[{"id":"organizador-desenvolvedor","from":"organizador","to":"desenvolvedor"},{"id":"desenvolvedor-revisor","from":"desenvolvedor","to":"revisor"},{"id":"revisor-decisao","from":"revisor","to":"decisao"},{"id":"decisao-corrigir","from":"decisao","to":"desenvolvedor","label":"reprovado: corrigir","condition":{"path":"aprovado","equals":false}},{"id":"decisao-fim","from":"decisao","to":"fim","label":"aprovado"},{"id":"chat-organizador","from":"chat","to":"organizador"}],"limits":{"maxVisitsPerNode":5}});

describe("revisão desenhada à mão vira revisão com volta", () => {
  it("o pipeline UnyraERP: revisor ganha a volta para o dev; Decisão e Fim saem", () => {
    const { graph, converted } = upgradeLegacyReviews(unyra());
    expect(converted).toEqual(["Revisor - UnyraERP"]);
    const rev = graph.nodes.find((n) => n.id === "revisor")!;
    expect(rev.type === "agent" && rev.review).toEqual({ returnTo: "desenvolvedor", maxRounds: 3 });
    expect(rev.type === "agent" && rev.outputSchema).toBeUndefined();
    expect(graph.nodes.map((n) => n.id).sort()).toEqual(["chat", "desenvolvedor", "organizador", "revisor"]);
    expect(graph.edges.map((e) => `${e.from}>${e.to}`).sort()).toEqual(["chat>organizador", "desenvolvedor>revisor", "organizador>desenvolvedor"]);
    // O resultado é um pipeline válido.
    expect(() => parseGraph(graph)).not.toThrow();
  });

  it("aprovado seguindo para outra etapa: vira ligação comum", () => {
    const g = unyra();
    const doc = { id: "doc", type: "agent" as const, role: "doc", systemPrompt: "", allowedTools: [], permissionMode: "acceptEdits" as const };
    const graph = parseGraph({ ...g, nodes: [...g.nodes, doc], edges: g.edges.map((e) => (e.id === "decisao-fim" ? { ...e, to: "doc" } : e)).concat([{ id: "doc-fim", from: "doc", to: "fim" }]) });
    const up = upgradeLegacyReviews(graph).graph;
    expect(up.edges.some((e) => e.from === "revisor" && e.to === "doc" && !e.condition)).toBe(true);
    expect(up.nodes.some((n) => n.id === "fim")).toBe(true);
  });

  it("o que não reconhece fica como está", () => {
    const g = unyra();
    // A Decisão volta para o próprio revisor: não é o laço dev ⇄ revisor
    const odd = parseGraph({ ...g, edges: g.edges.map((e) => (e.id === "decisao-corrigir" ? { ...e, to: "revisor" } : e)) });
    expect(upgradeLegacyReviews(odd).converted).toEqual([]);
    const done = upgradeLegacyReviews(g).graph;
    expect(upgradeLegacyReviews(done).converted).toEqual([]);
  });
});
