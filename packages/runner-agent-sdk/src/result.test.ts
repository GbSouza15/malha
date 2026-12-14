import { describe, expect, it } from "vitest";
import { isSystemTurnResult, openFollowUps } from "./index.js";

type R = Parameters<typeof isSystemTurnResult>[0];
const result = (over: Record<string, unknown>): R =>
  ({ type: "result", subtype: "success", is_error: false, result: "", usage: { input_tokens: 0, output_tokens: 0 }, total_cost_usd: 0, num_turns: 0, ...over }) as unknown as R;

describe("turno do próprio Claude Code (avisos de tarefas da sessão anterior)", () => {
  it("vazio, sem eco e sem resposta do modelo: não é a resposta do pedido", () => {
    expect(isSystemTurnResult(result({}))).toBe(true);
  });

  it("com texto ou com resposta do modelo, é a resposta", () => {
    expect(isSystemTurnResult(result({ result: "Pronto." }))).toBe(false);
    expect(isSystemTurnResult(result({ usage: { input_tokens: 10, output_tokens: 40 } }))).toBe(false);
  });

  it("erro nunca é ignorado", () => {
    expect(isSystemTurnResult(result({ is_error: true }))).toBe(false);
    expect(isSystemTurnResult(result({ subtype: "error_during_execution" }))).toBe(false);
  });

  it("no modo streaming, o eco diz de quem é o resultado", () => {
    const live = openFollowUps("pedido", { take: () => [], onArrive: () => () => {} } as never);
    // O primeiro envio (o pedido) só ganha id quando a entrada é lida.
    void live.input.next();
    const [mine] = [...live.sent];
    expect(isSystemTurnResult(result({ user_message_uuids: ["outro"] }), live.sent)).toBe(true);
    expect(isSystemTurnResult(result({ user_message_uuids: [mine] }), live.sent)).toBe(false);
    expect(isSystemTurnResult(result({ user_message_uuid: mine }), live.sent)).toBe(false);
    live.stop();
  });

  it("sem a lista dos nossos envios, um eco conta como resposta", () => {
    expect(isSystemTurnResult(result({ user_message_uuids: ["x"] }))).toBe(false);
  });
});
