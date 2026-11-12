import { describe, expect, it } from "vitest";
import { findTemplate } from "@malha/templates";
import { edgeCaption, edgePriority, flowToGraphInput, graphToFlow, moveEdgePriority, newNodeSpec, validateGraph } from "./flow";
import { useEditor } from "../state/editor";

describe("modo conversa no editor", () => {
  const team = findTemplate("conversa-equipe")!.graph;

  it("a ligação 'pode chamar' vai e volta do arquivo", () => {
    const { meta, nodes, edges } = graphToFlow(team);
    expect(edges.filter((e) => e.data?.kind === "call").map((e) => e.id)).toEqual(["chat-dev", "chat-rev"]);
    const back = validateGraph(flowToGraphInput(meta, nodes, edges));
    expect(back.ok && back.graph.edges.filter((e) => e.kind === "call").length).toBe(2);
  });

  it("'pode chamar' tem legenda própria e não disputa a vez com as ligações comuns", () => {
    const { edges } = graphToFlow(team);
    const call = edges.find((e) => e.id === "chat-dev")!;
    expect(edgeCaption(edges, call)).toBe("pode chamar");
    expect(edgePriority(edges, "chat-dev")).toEqual({ index: 1, total: 2 });
    // A verificação tem duas saídas comuns: a vez continua só entre elas.
    expect(edgePriority(edges, "verificar-chat")).toEqual({ index: 2, total: 2 });
    expect(moveEdgePriority(edges, "chat-rev", -1).map((e) => e.id).slice(0, 2)).toEqual(["chat-rev", "chat-dev"]);
  });

  it("bloco chat novo vira a entrada; só um por pipeline; ligar o chat a um segundo bloco forma uma equipe", () => {
    const ed = useEditor.getState();
    ed.newGraph();
    ed.addNode("chat", { x: 0, y: 0 });
    ed.addNode("chat", { x: 0, y: 0 });
    let s = useEditor.getState();
    expect(s.nodes.filter((n) => n.data.spec.type === "chat")).toHaveLength(1);
    expect(s.meta.entry).toBe("chat");
    expect(newNodeSpec("chat", "c")).toMatchObject({ type: "chat", memory: true, readFiles: true, instructions: "" });

    ed.addNode("agent", { x: 400, y: 0 });
    const second = useEditor.getState().nodes.at(-1)!.id;
    ed.onConnect({ source: "chat", target: "dev", sourceHandle: null, targetHandle: null });
    expect(useEditor.getState().edges.find((e) => e.source === "chat")?.data?.kind).toBeUndefined();
    ed.onConnect({ source: "chat", target: second, sourceHandle: null, targetHandle: null });
    s = useEditor.getState();
    expect(s.edges.filter((e) => e.source === "chat").map((e) => e.data?.kind)).toEqual(["call", "call"]);

    // Trocar o tipo no painel: "sempre passa por" tira a marca; "pode chamar" tira a condição.
    const id = s.edges.find((e) => e.source === "chat")!.id;
    ed.updateEdge(id, { kind: null });
    expect(useEditor.getState().edges.find((e) => e.id === id)?.data?.kind).toBeUndefined();
    ed.updateEdge(id, { condition: { path: "x", equals: true } });
    ed.updateEdge(id, { kind: "call" });
    expect(useEditor.getState().edges.find((e) => e.id === id)?.data).toMatchObject({ kind: "call", condition: undefined });
  });
});
