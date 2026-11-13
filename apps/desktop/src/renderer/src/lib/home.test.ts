import { describe, expect, it } from "vitest";
import { claudeSpend, greeting, priceOf } from "./home";

describe("tela de início", () => {
  it("saudação pela hora", () => {
    expect(greeting(new Date(2026, 0, 1, 9))).toBe("Bom dia");
    expect(greeting(new Date(2026, 0, 1, 20))).toBe("Boa noite");
  });

  it("preço pelo modelo: o mais específico primeiro", () => {
    expect(priceOf("claude-opus-5-5")).toEqual({ input: 4, output: 20, cacheRead: 0.2 });
    expect(priceOf("claude-opus-5")).toEqual({ input: 5, output: 25, cacheRead: 0.5 });
    expect(priceOf("claude-haiku-4-5-20251001")?.input).toBe(1);
    expect(priceOf("gpt-6-luna")).toBeNull();
  });

  it("gasto estimado no período; modelo sem preço conta tokens mas não valor", () => {
    const now = new Date(2026, 10, 10, 12);
    const rows = [
      { date: "2026-11-10", model: "claude-opus-5-5", input: 1_000_000, output: 100_000, cacheRead: 10_000_000, responses: 5 },
      { date: "2026-11-01", model: "claude-sonnet-5-5", input: 2_000_000, output: 0, cacheRead: 0, responses: 1 },
      { date: "2026-11-10", model: "modelo-novo", input: 10, output: 10, cacheRead: 0, responses: 1 },
    ];
    const hoje = claudeSpend(rows, 1, now);
    expect(hoje.usd).toBeCloseTo(4 + 2 + 2, 5);
    expect(hoje.tokens).toBe(1_100_020);
    expect(hoje.unpriced).toEqual(["modelo-novo"]);
    expect(claudeSpend(rows, 30, now).usd).toBeCloseTo(12, 5);
    // Escrever no cache custa mais: +0,25× a entrada no de 5 min, +1× no de 1 hora (Opus 5.5: US$ 4 por milhão)
    const escrita = [{ date: "2026-11-10", model: "claude-opus-5-5", input: 2_000_000, output: 0, cacheRead: 0, cacheWrite5m: 1_000_000, cacheWrite1h: 1_000_000, responses: 1 }];
    expect(claudeSpend(escrita, 1, now).usd).toBeCloseTo(2 * 4 + 0.25 * 4 + 1 * 4, 5);
  });
});
