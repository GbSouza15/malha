import { describe, expect, it } from "vitest";
import { parseGraph, type AgentNode } from "@malha/graph-schema";
import type { AgentRunRequest } from "@malha/engine/types";
import { AgentSdkRunner, buildLocalLoginEnv, buildSdkOptions, describeToolUse } from "./index.js";

function agentNode(extra: Record<string, unknown> = {}): AgentNode {
  const g = parseGraph({
    version: 1,
    id: "g",
    name: "g",
    entry: "a",
    nodes: [{ id: "a", type: "agent", role: "dev", systemPrompt: "x", allowedTools: ["Read"], ...extra }],
  });
  return g.nodes[0] as AgentNode;
}

const o = { env: {}, abortController: new AbortController() };
const req = (extra: Record<string, unknown>, over: Partial<AgentRunRequest> = {}): AgentRunRequest => ({
  node: agentNode(extra),
  prompt: "faça",
  cwd: "/proj",
  ...over,
});

type CanUse = (tool: string, input: Record<string, unknown>, o: { signal: AbortSignal }) => Promise<{ behavior: string }>;

describe("perguntar permissão (permissionMode manual)", () => {
  it("com quem responda: as ferramentas de trabalho existem, o liberado passa direto e o resto vai para canUseTool", async () => {
    const asked: Array<{ tool: string; detail: string }> = [];
    const opts = buildSdkOptions(req({ permissionMode: "manual" }, { askPermission: async (a) => (asked.push(a), a.detail === "npm test") }), o);
    expect(opts.tools).toEqual(expect.arrayContaining(["Read", "Edit", "Bash"]));
    expect(opts.allowedTools).toEqual(["Read"]);
    expect(opts.permissionMode).toBe("default");
    const canUse = opts.canUseTool as unknown as CanUse;
    const signal = new AbortController().signal;
    expect((await canUse("Bash", { command: "npm test" }, { signal })).behavior).toBe("allow");
    expect((await canUse("Bash", { command: "rm -rf x" }, { signal })).behavior).toBe("deny");
    expect(asked).toEqual([
      { tool: "Bash", detail: "npm test" },
      { tool: "Bash", detail: "rm -rf x" },
    ]);
  });

  it("sem quem responda, ou em outro modo, nada muda: só as ferramentas listadas e sem canUseTool", () => {
    const ask = async () => true;
    for (const r of [req({ permissionMode: "manual" }), req({ permissionMode: "dontAsk" }, { askPermission: ask })]) {
      const opts = buildSdkOptions(r, o);
      expect(opts.tools).toEqual(["Read"]);
      expect(opts.canUseTool).toBeUndefined();
    }
  });

  it("automático: todas as ferramentas e tudo permitido sem perguntar a ninguém", async () => {
    const asked: unknown[] = [];
    const opts = buildSdkOptions(req({ permissionMode: "auto" }, { askPermission: async (a) => (asked.push(a), false) }), o);
    expect(opts.tools).toEqual({ type: "preset", preset: "claude_code" });
    expect(opts.permissionMode).toBe("default");
    const canUse = opts.canUseTool as unknown as CanUse;
    expect((await canUse("Bash", { command: "git commit -m x" }, { signal: new AbortController().signal })).behavior).toBe("allow");
    expect(asked).toEqual([]);
  });

  it("descreve o alvo do pedido sem o nome da ferramenta", () => {
    expect(describeToolUse({ command: "npm install", description: "instala" })).toBe("npm install");
    expect(describeToolUse({ file_path: "src/a.ts", old_string: "x" })).toBe("src/a.ts");
    expect(describeToolUse({ url: "https://x.dev" })).toBe("https://x.dev");
  });
});

describe("login local (build pessoal)", () => {
  it("usa o ambiente do usuário sem a marca de sessão aninhada e não exige API key", async () => {
    expect(buildLocalLoginEnv({ PATH: "/p", CLAUDECODE: "1", HOME: "/h" })).toEqual({ PATH: "/p", HOME: "/h", CLAUDE_AGENT_SDK_CLIENT_APP: "malha", ENABLE_CLAUDEAI_MCP_SERVERS: "false", CLAUDE_CODE_AUTO_COMPACT_WINDOW: "150k" });
    const calls: Array<{ options: Record<string, unknown> }> = [];
    const queryFn = ((params: { options: Record<string, unknown> }) => {
      calls.push(params);
      async function* gen() {
        yield { type: "system", subtype: "init", apiKeySource: "none", model: "m" };
        yield { type: "result", subtype: "success", is_error: false, result: "ok", total_cost_usd: 0, num_turns: 1 };
      }
      return Object.assign(gen(), { close: () => undefined });
    }) as never;
    const res = await new AgentSdkRunner({ localLogin: true, queryFn, baseEnv: { PATH: "/p" } }).run(req({}));
    expect(res.text).toBe("ok");
    expect((calls[0]!.options["env"] as Record<string, string>)["ANTHROPIC_API_KEY"]).toBeUndefined();
  });
});
