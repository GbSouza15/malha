import { describe, expect, it } from "vitest";
import { parseGraph, GRAPH_SCHEMA_VERSION } from "@malha/graph-schema";
import { talkGraphProblem } from "./talk";

const base = (agent: Record<string, unknown> = {}, extra: { nodes?: unknown[]; edges?: unknown[]; id?: string } = {}) =>
  parseGraph({
    version: GRAPH_SCHEMA_VERSION,
    id: extra.id ?? "conversa",
    name: "Conversa",
    entry: "chat",
    nodes: [
      { id: "chat", type: "chat", label: "Conversa", instructions: "", memory: true, position: { x: 0, y: 0 } },
      { id: "ia", type: "agent", label: "IA", role: "IA", systemPrompt: "responda", permissionMode: "dontAsk", allowedTools: [], position: { x: 300, y: 0 }, ...agent },
      ...(extra.nodes ?? []),
    ],
    edges: [{ id: "chat-ia", from: "chat", to: "ia" }, ...(extra.edges ?? [])],
  });

describe("talkGraphProblem", () => {
  it("aceita o chat com uma IA que só escreve", () => {
    expect(talkGraphProblem(base())).toBeNull();
    expect(talkGraphProblem(base({ model: "sonnet" }))).toBeNull();
  });
  it("recusa ferramentas, modo automático e agentes salvos", () => {
    expect(talkGraphProblem(base({ allowedTools: ["Bash"] }))).toMatch(/ferramentas/);
    expect(talkGraphProblem(base({ permissionMode: "auto" }))).toMatch(/ferramentas/);
    expect(talkGraphProblem(base({ permissionMode: "manual" }))).toMatch(/ferramentas/);
    expect(talkGraphProblem(base({ agentId: "x" }))).toMatch(/agentes salvos/);
    expect(talkGraphProblem(base({ connectors: ["navegador"] }))).toMatch(/ferramentas/);
  });
  it("recusa outro grafo e um segundo agente", () => {
    expect(talkGraphProblem(base({}, { id: "time-1" }))).toMatch(/outro pipeline/);
    const two = base({}, { nodes: [{ id: "b", type: "agent", label: "B", role: "B", systemPrompt: "", position: { x: 600, y: 0 } }], edges: [{ id: "ia-b", from: "ia", to: "b", kind: "call" }] });
    expect(talkGraphProblem(two)).toMatch(/só o chat e uma IA/);
  });
});
