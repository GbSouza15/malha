import { describe, expect, it } from "vitest";
import { parseGraph, type AgentNode } from "@malha/graph-schema";
import { buildClaudeArgs, parseClaudeResult } from "./index.js";

function agentNode(extra: Record<string, unknown> = {}): AgentNode {
  const g = parseGraph({
    version: 1,
    id: "g",
    name: "g",
    entry: "a",
    nodes: [{ id: "a", type: "agent", role: "dev", systemPrompt: "Implemente.", ...extra }],
  });
  return g.nodes[0] as AgentNode;
}

describe("buildClaudeArgs", () => {
  it("sem ferramentas declaradas, desliga todas (nunca libera tudo)", () => {
    const args = buildClaudeArgs({ node: agentNode(), prompt: "x", cwd: "." });
    const i = args.indexOf("--tools");
    expect(i).toBeGreaterThan(-1);
    expect(args[i + 1]).toBe("");
    expect(args).not.toContain("--allowed-tools");
  });

  it("passa ferramentas, modo de permissão, modelo e schema", () => {
    const schema = { type: "object", properties: { approved: { type: "boolean" } } };
    const args = buildClaudeArgs(
      {
        node: agentNode({
          allowedTools: ["Read", "Bash(node *)"],
          permissionMode: "dontAsk",
          model: "opus",
          outputSchema: schema,
        }),
        prompt: "x",
        cwd: ".",
      },
      "sonnet",
    );
    expect(args.slice(args.indexOf("--allowed-tools") + 1, args.indexOf("--allowed-tools") + 3)).toEqual([
      "Read",
      "Bash(node *)",
    ]);
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("dontAsk");
    expect(args[args.indexOf("--model") + 1]).toBe("opus"); // nó vence o padrão
    expect(JSON.parse(args[args.indexOf("--json-schema") + 1]!)).toEqual(schema);
  });

  it("usa o modelo padrão e aplica o orçamento restante", () => {
    const args = buildClaudeArgs({ node: agentNode(), prompt: "x", cwd: ".", budgetRemainingUsd: 0.5 }, "sonnet");
    expect(args[args.indexOf("--model") + 1]).toBe("sonnet");
    expect(args[args.indexOf("--max-budget-usd") + 1]).toBe("0.5000");
  });

  it("não envia o prompt como argumento (vai por stdin)", () => {
    const args = buildClaudeArgs({ node: agentNode(), prompt: "SEGREDO-DO-PROMPT", cwd: "." });
    expect(args.join(" ")).not.toContain("SEGREDO-DO-PROMPT");
  });
});

describe("parseClaudeResult", () => {
  it("usa structured_output quando o nó tem schema", () => {
    const r = parseClaudeResult(
      { subtype: "success", result: '{"ok":true}', structured_output: { ok: true }, total_cost_usd: 0.02, num_turns: 2 },
      true,
    );
    expect(r).toMatchObject({ output: { ok: true }, costUsd: 0.02, turns: 2 });
  });

  it("sem schema, a saída é { text }", () => {
    const r = parseClaudeResult({ subtype: "success", result: "feito", total_cost_usd: 0.1 }, false);
    expect(r.output).toEqual({ text: "feito" });
  });

  it("lança quando o nó exige schema e o claude não devolveu", () => {
    expect(() => parseClaudeResult({ subtype: "success", result: "texto livre" }, true)).toThrow(/structured_output/);
  });

  it("lança em is_error e em subtype diferente de success", () => {
    expect(() => parseClaudeResult({ is_error: true, result: "falhou" }, false)).toThrow(/falhou/);
    expect(() => parseClaudeResult({ subtype: "error_max_budget_usd" }, false)).toThrow(/error_max_budget_usd/);
  });
});
