import { describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import type { AgentProfile } from "@malha/conversation";
import type { Project } from "../../../shared/api";
import { findSquad, readRules, squadGraph, squadMembers, writeRules } from "./squad";

const project: Project = { id: "p1", name: "Malha Sound", repo: "D:\\malha-sound", icon: "terra", createdAt: "2026-01-01" };
const agent = (id: string, name: string, projectId?: string) => ({ id, name, purpose: "", provider: "claude", model: null, mode: "ask", web: false, icon: "lua", cwd: "", isolate: false, createdAt: "", ...(projectId ? { projectId } : {}) }) as unknown as AgentProfile;

describe("time pronto do projeto", () => {
  it("sem agentes salvos: Organizador → Dev ⇄ Revisor padrão, válido e com a revisão voltando ao Dev", () => {
    const g = parseGraph(squadGraph(project, squadMembers(project, [])));
    expect(g.id).toBe("time-p1");
    expect(g.edges.map((e) => `${e.from}>${e.to}`)).toEqual(["chat>org", "org>dev", "dev>rev"]);
    const rev = g.nodes.find((n) => n.id === "rev")!;
    expect(rev.type === "agent" && rev.review).toEqual({ returnTo: "dev", maxRounds: 3 });
    const dev = g.nodes.find((n) => n.id === "dev")!;
    expect(dev.type === "agent" && dev.permissionMode).toBe("manual");
  });

  it("usa os agentes do projeto (ou gerais) pelo papel no nome, com o do projeto primeiro", () => {
    const agents = [agent("g1", "Dev geral"), agent("a1", "Desenvolvedor - UnyraERP", "p1"), agent("a2", "Revisor - UnyraERP", "p1"), agent("x", "Revisor de outro", "p2")];
    const m = squadMembers(project, agents);
    expect(m.map((x) => x.agentId ?? x.name)).toEqual(["Organizador", "a1", "a2"]);
    const g = parseGraph(squadGraph(project, m));
    expect(g.nodes.find((n) => n.id === "dev")).toMatchObject({ agentId: "a1", label: "Desenvolvedor - UnyraERP" });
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

describe("formações do time", () => {
  it("cada formação vira um fluxo válido, na ordem do time", () => {
    const m = squadMembers(project, []);
    const flow = (kind: "full" | "pair" | "solo" | "ask") => parseGraph(squadGraph(project, m, kind)).edges.map((e) => `${e.from}>${e.to}`);
    expect(flow("full")).toEqual(["chat>org", "org>dev", "dev>rev"]);
    expect(flow("pair")).toEqual(["chat>dev", "dev>rev"]);
    expect(flow("solo")).toEqual(["chat>dev"]);
    expect(flow("ask")).toEqual(["chat>org"]);
  });

  it("/squad acha pela chave ou pelo nome, sem acento", () => {
    expect(findSquad("so dev")?.kind).toBe("solo");
    expect(findSquad("perguntas")?.kind).toBe("ask");
    expect(findSquad("pair")?.kind).toBe("pair");
    expect(findSquad("xyz")).toBeUndefined();
  });
});
