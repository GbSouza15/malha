import { describe, expect, it } from "vitest";
import { classifyFailure, nextProviders, readFallback, resetTimeOf, switchNote, takeoverPreamble } from "./fallback";

describe("modelo reserva", () => {
  it("reconhece limite do plano e queda, e deixa o resto passar", () => {
    expect(classifyFailure("claude terminou com error_during_execution: Claude AI usage limit reached|1765900800")).toBe("limit");
    expect(classifyFailure("You've hit your limit · resets 3pm")).toBe("limit");
    expect(classifyFailure("Limite de uso da API atingido. Espere um pouco.")).toBe("limit");
    expect(classifyFailure("429 rate_limit_error")).toBe("limit");
    expect(classifyFailure("API sobrecarregada (529 overloaded)")).toBe("outage");
    expect(classifyFailure("arquivo não encontrado")).toBeNull();
    expect(classifyFailure("execução cancelada")).toBeNull();
  });

  it("acha quando libera: instante, hora com am/pm e hora de 24 h (amanhã se já passou)", () => {
    const now = new Date(2026, 11, 15, 13, 0);
    expect(resetTimeOf("limit reached|1765900800", now)?.getTime()).toBe(1765900800 * 1000);
    expect(resetTimeOf("resets 3pm", now)).toEqual(new Date(2026, 11, 15, 15, 0));
    expect(resetTimeOf("try again at 9:05 AM", now)).toEqual(new Date(2026, 11, 16, 9, 5));
    expect(resetTimeOf("libera às 15:30", now)).toEqual(new Date(2026, 11, 15, 15, 30));
    expect(resetTimeOf("sem hora", now)).toBeNull();
  });

  it("a próxima vem da ordem, depois da atual, só entre as conectadas", () => {
    const order = ["claude-code", "codex", "api"] as const;
    expect(nextProviders(order, "claude-code", () => true)).toEqual(["codex", "api"]);
    expect(nextProviders(order, "claude-code", (p) => p !== "codex")).toEqual(["api"]);
    expect(nextProviders(order, "api", () => true)).toEqual([]);
  });

  it("o aviso e o começo do pedido de quem assume", () => {
    expect(switchNote("claude-code", "codex", "limit", new Date(2026, 0, 1, 15, 0))).toBe("O Claude Code chegou ao limite do plano (libera às 15:00). O Codex continua, com a conversa e a mesma cópia do projeto.");
    const pre = takeoverPreamble("claude-code", "limit", "Pessoa: oi", true);
    expect(pre).toContain("git status");
    expect(pre).toContain("faça você mesmo");
    expect(pre).toContain("Pessoa: oi");
  });

  it("configuração gravada: modo desconhecido vira automático e a ordem sempre tem as três, sem repetir", () => {
    expect(readFallback({ mode: "x", order: ["api", "api", "nada"] })).toEqual({ mode: "auto", order: ["api", "claude-code", "codex"], backToFirst: true, onOutage: true });
    expect(readFallback({ mode: "stop", backToFirst: false, onOutage: false }).mode).toBe("stop");
  });
});
