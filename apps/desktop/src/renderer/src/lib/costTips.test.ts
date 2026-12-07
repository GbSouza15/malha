import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../../../shared/api";
import { BIG_REQUEST_TOKENS, LONG_CONVERSATION, conversationCost, economyTip } from "./costTips";

let seq = 0;
const reply = (patch: Partial<ChatMessage> = {}): ChatMessage => ({ seq: ++seq, role: "assistant", text: "ok", runId: "r", status: "completed", costUsd: 0.1, ts: "", ...patch });
const ask = (): ChatMessage => ({ seq: ++seq, role: "user", text: "faz", runId: null, status: null, costUsd: 0, ts: "" });
const usage = (input: number) => ({ input, output: 100, cacheRead: 0, cacheWrite: 0 });

describe("conversationCost", () => {
  it("soma o custo e os tokens só das respostas", () => {
    const c = conversationCost([ask(), reply({ costUsd: 0.25, usage: usage(1000) }), ask(), reply({ costUsd: 0.5 })]);
    expect(c).toEqual({ usd: 0.75, tokens: 1100, replies: 2 });
  });
});

describe("economyTip", () => {
  it("nada numa conversa curta e barata", () => {
    expect(economyTip([ask(), reply()], "sonnet")).toBeNull();
    expect(economyTip([], undefined)).toBeNull();
  });
  it("pedido que leu demais vem antes de tudo", () => {
    expect(economyTip([ask(), reply({ usage: usage(BIG_REQUEST_TOKENS), costUsd: 5 })], "opus")?.id).toBe("big");
  });
  it("pedido caro num modelo grande sugere um menor", () => {
    expect(economyTip([ask(), reply({ costUsd: 1.5 })], "opus")?.id).toBe("model");
    expect(economyTip([ask(), reply({ costUsd: 1.5, usage: { ...usage(10), models: ["claude-opus-5-5"] } })], undefined)?.id).toBe("model");
    expect(economyTip([ask(), reply({ costUsd: 1.5 })], "sonnet")).toBeNull();
  });
  it("conversa longa sugere /nova", () => {
    const list = Array.from({ length: LONG_CONVERSATION }, () => [ask(), reply()]).flat();
    expect(economyTip(list, "sonnet")?.id).toBe("long");
    expect(economyTip(list.slice(0, -2), "sonnet")).toBeNull();
  });
});
