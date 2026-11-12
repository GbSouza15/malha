import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

// API Messages falsa, só para testes: permite exercitar o SDK e o binário REAIS do Claude Code sem rede,
// sem custo e sem chave de verdade. O "modelo" obedece a marcadores no texto do prompt:
//   ESCREVER <arquivo> <conteúdo>   -> chama a ferramenta Write
//   DORMIR <arquivo-de-pid>          -> chama Bash rodando um processo que grava o pid e dorme 60 s
//   JSON                             -> chama a ferramenta de saída estruturada
//   (qualquer outro)                 -> responde "ok"
// Depois de receber o resultado de uma ferramenta, responde com texto final.

export interface SeenRequest {
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: Record<string, unknown> | undefined;
}

type Block = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: unknown };

export interface FakeAnthropic {
  url: string;
  seen: SeenRequest[];
  /** Chaves aceitas; qualquer outra recebe 401. Vazio = aceita todas. */
  validKeys: Set<string>;
  close(): Promise<void>;
}

function lastUserText(body: Record<string, unknown> | undefined): { text: string; hasToolResult: boolean } {
  const messages = (body?.["messages"] as Array<{ role: string; content: unknown }> | undefined) ?? [];
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const content = lastUser?.content;
  if (typeof content === "string") return { text: content, hasToolResult: false };
  const blocks = (Array.isArray(content) ? content : []) as Array<{ type: string; text?: string }>;
  return {
    text: blocks.map((b) => b.text ?? "").join("\n"),
    hasToolResult: blocks.some((b) => b.type === "tool_result"),
  };
}

function decide(body: Record<string, unknown> | undefined): { blocks: Block[]; stop: "end_turn" | "tool_use" } {
  const { text, hasToolResult } = lastUserText(body);
  if (hasToolResult) return { blocks: [{ type: "text", text: "feito" }], stop: "end_turn" };

  const write = /ESCREVER (\S+) (\S+)/.exec(text);
  if (write) return { blocks: [{ type: "tool_use", id: "toolu_w1", name: "Write", input: { file_path: write[1], content: write[2] } }], stop: "tool_use" };

  const sleep = /DORMIR (\S+)/.exec(text);
  if (sleep) {
    const script = `require('fs').writeFileSync(${JSON.stringify(sleep[1])}, String(process.pid)); setTimeout(() => {}, 60000)`;
    return {
      blocks: [{ type: "tool_use", id: "toolu_b1", name: "Bash", input: { command: `node -e "${script.replace(/"/g, "'")}"` } }],
      stop: "tool_use",
    };
  }

  if (/\bJSON\b/.test(text)) {
    const tools = (body?.["tools"] as Array<{ name: string }> | undefined) ?? [];
    const name = tools.find((t) => /structured/i.test(t.name))?.name;
    if (name) return { blocks: [{ type: "tool_use", id: "toolu_s1", name, input: { approved: true, issues: [] } }], stop: "tool_use" };
  }
  return { blocks: [{ type: "text", text: "ok" }], stop: "end_turn" };
}

function writeSse(res: ServerResponse, model: string, blocks: Block[], stop: string) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const ev = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  ev("message_start", {
    type: "message_start",
    message: { id: "msg_fake", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 25, output_tokens: 1 } },
  });
  blocks.forEach((b, index) => {
    if (b.type === "text") {
      ev("content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } });
      ev("content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: b.text } });
    } else {
      ev("content_block_start", { type: "content_block_start", index, content_block: { type: "tool_use", id: b.id, name: b.name, input: {} } });
      ev("content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
    }
    ev("content_block_stop", { type: "content_block_stop", index });
  });
  ev("message_delta", { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 12 } });
  ev("message_stop", { type: "message_stop" });
  res.end();
}

export async function startFakeAnthropic(validKeys: string[] = []): Promise<FakeAnthropic> {
  const seen: SeenRequest[] = [];
  const keys = new Set(validKeys);

  const handle = (req: IncomingMessage, res: ServerResponse, raw: string) => {
    const path = (req.url ?? "").split("?")[0] ?? "";
    let body: Record<string, unknown> | undefined;
    try {
      body = raw ? (JSON.parse(raw) as Record<string, unknown>) : undefined;
    } catch {
      body = undefined;
    }
    seen.push({ path, headers: req.headers, body });

    if (!path.endsWith("/v1/messages")) {
      res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type: "not_found_error", message: "não implementado no fake" } }));
      return;
    }
    const key = req.headers["x-api-key"];
    if (keys.size > 0 && !(typeof key === "string" && keys.has(key))) {
      // Como a API real: `x-should-retry: false` impede o cliente de repetir uma chave que nunca vai funcionar.
      res
        .writeHead(401, { "content-type": "application/json", "x-should-retry": "false", "request-id": "req_fake" })
        .end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" }, request_id: "req_fake" }));
      return;
    }
    const model = typeof body?.["model"] === "string" ? (body["model"] as string) : "claude-haiku-5-5";
    const { blocks, stop } = decide(body);
    if (body?.["stream"]) return writeSse(res, model, blocks, stop);
    res.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({ id: "msg_fake", type: "message", role: "assistant", model, content: blocks, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 25, output_tokens: 12 } }),
    );
  };

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => handle(req, res, Buffer.concat(chunks).toString("utf8")));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    validKeys: keys,
    close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))),
  };
}
