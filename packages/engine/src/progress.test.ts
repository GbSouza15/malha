import { describe, expect, it } from "vitest";
import { draftStream } from "./progress.js";

describe("draftStream: a resposta aparecendo", () => {
  const ev = (event: unknown, parent: string | null = null) => ({ type: "stream_event", event, parent_tool_use_id: parent });
  it("junta os pedaços de texto do bloco atual e recomeça no próximo bloco", () => {
    const d = draftStream();
    expect(d(ev({ type: "content_block_start", index: 0, content_block: { type: "text" } }))).toBeUndefined();
    expect(d(ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Olá" } }))).toEqual({ kind: "text", text: "Olá" });
    expect(d(ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: ", mundo" } }))).toEqual({ kind: "text", text: "Olá, mundo" });
    d(ev({ type: "content_block_stop", index: 0 }));
    d(ev({ type: "content_block_start", index: 1, content_block: { type: "text" } }));
    expect(d(ev({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Outro" } }))).toEqual({ kind: "text", text: "Outro" });
  });
  it("raciocínio: só avisa que está pensando, sem o conteúdo", () => {
    const d = draftStream();
    expect(d(ev({ type: "content_block_start", index: 0, content_block: { type: "thinking" } }))).toEqual({ kind: "thinking", text: "" });
    expect(d(ev({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "segredo" } }))).toEqual({ kind: "thinking", text: "" });
  });
  it("ignora ferramentas, subagentes e outras mensagens", () => {
    const d = draftStream();
    d(ev({ type: "content_block_start", index: 0, content_block: { type: "tool_use" } }));
    expect(d(ev({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{" } }))).toBeUndefined();
    expect(d(ev({ type: "content_block_start", index: 0, content_block: { type: "text" } }, "toolu_1"))).toBeUndefined();
    expect(d({ type: "assistant", message: { content: [] } })).toBeUndefined();
  });
});
