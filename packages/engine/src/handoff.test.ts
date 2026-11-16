import { describe, expect, it } from "vitest";
import { buildAgentPrompt } from "./executor.js";
import { COMMAND_HEAD, COMMAND_TAIL, handoffSection, headTail, renderOutput } from "./handoff.js";

describe("passagem entre etapas", () => {
  it("texto de agente vai como texto, sem JSON nem aspas escapadas", () => {
    const p = buildAgentPrompt("Revise", "dev", { text: 'Mudei "login.ts"\ne os testes.' });
    expect(p).toContain('# Saída do nó anterior (dev)\nMudei "login.ts"\ne os testes.');
    expect(p).not.toContain("```json");
  });

  it("saída estruturada vira JSON compacto", () => {
    expect(renderOutput({ aprovado: false, motivo: "faltou teste" })).toBe('{"aprovado":false,"motivo":"faltou teste"}');
  });

  it("comando: código de saída e só o começo e o fim do que imprimiu (o erro costuma estar no fim)", () => {
    const longo = "a".repeat(5000) + "MEIO" + "b".repeat(20000) + "ERRO NO FIM";
    const r = renderOutput({ ok: false, exitCode: 1, stdout: longo, stderr: "", timedOut: false });
    expect(r).toContain("Código de saída: 1");
    expect(r).toContain("ERRO NO FIM");
    expect(r).not.toContain("MEIO");
    expect(r).toMatch(/caracteres cortados/);
    expect(r.length).toBeLessThan(COMMAND_HEAD + COMMAND_TAIL + 200);
    // Curto: inteiro
    expect(renderOutput({ ok: true, exitCode: 0, stdout: "12 passed", stderr: "", timedOut: false })).toBe("Código de saída: 0\n\nSaída:\n12 passed");
  });

  it("juntar: cada ramo com o seu título, e os que falharam", () => {
    const r = renderOutput({ ok: false, results: { a: { text: "feito A" }, b: { ok: true } }, failed: { c: { reason: "node_error", message: "quebrou" } }, conflicts: [] });
    expect(r).toBe('## a\nfeito A\n\n## b\n{"ok":true}\n\n## Ramos que falharam\n- c: quebrou');
  });

  it("corta o meio de uma passagem enorme", () => {
    expect(headTail("12345", 2, 2)).toBe("12\n[… 1 caracteres cortados …]\n45");
    expect(handoffSection("x", { text: "y".repeat(100_000) }).length).toBeLessThan(41_000);
  });
});
