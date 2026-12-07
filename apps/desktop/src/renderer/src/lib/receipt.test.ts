import { describe, expect, it } from "vitest";
import { bigChange, checkTrend, ruleFromCorrection } from "./receipt";

describe("ruleFromCorrection", () => {
  it("tira a regra de uma correção com instrução geral", () => {
    expect(ruleFromCorrection("não, use pnpm em vez de npm")).toBe("Use pnpm em vez de npm.");
    expect(ruleFromCorrection("Na verdade, prefiro tabs em vez de espaços.")).toBe("Prefiro tabs em vez de espaços.");
    expect(ruleFromCorrection("eu disse para não mexer nos testes. Não mexa na pasta tests")).toBe("Não mexa na pasta tests.");
  });

  it("aceita 'sempre' e 'nunca' mesmo sem ser correção", () => {
    expect(ruleFromCorrection("sempre rode os testes antes de terminar, por favor")).toBe("Sempre rode os testes antes de terminar.");
    expect(ruleFromCorrection("Nunca commite direto na main")).toBe("Nunca commite direto na main.");
  });

  it("não sugere nada para pedidos comuns ou correções sem instrução", () => {
    expect(ruleFromCorrection("adicione um botão de login")).toBeNull();
    expect(ruleFromCorrection("não, tá errado")).toBeNull();
    expect(ruleFromCorrection("use pnpm para instalar o pacote")).toBeNull();
    expect(ruleFromCorrection("/regra sempre usar pnpm")).toBeNull();
    expect(ruleFromCorrection("")).toBeNull();
  });

  it("'não use' sozinho pode ser só deste pedido; depois de uma correção, vira regra", () => {
    expect(ruleFromCorrection("não use any no TypeScript")).toBeNull();
    expect(ruleFromCorrection("não, não use any no TypeScript")).toBe("Não use any no TypeScript.");
  });
});

describe("checkTrend e bigChange", () => {
  const c = (ok: boolean | null, before: boolean | null) => ({ kind: "tests" as const, command: "npm test", ok, before, durationMs: 1 });
  it("compara com o recibo anterior", () => {
    expect(checkTrend(c(true, false))).toBe("fixed");
    expect(checkTrend(c(false, true))).toBe("broke");
    expect(checkTrend(c(true, true))).toBe("same");
    expect(checkTrend(c(true, null))).toBe("new");
    expect(checkTrend(c(null, true))).toBe("unknown");
  });
  it("mudança grande: muitas linhas ou muitos arquivos", () => {
    const f = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `f${i}`, additions: 1, deletions: 0, binary: false }));
    expect(bigChange({ files: f(2), additions: 100, deletions: 49 })).toBe(false);
    expect(bigChange({ files: f(2), additions: 100, deletions: 50 })).toBe(true);
    expect(bigChange({ files: f(8), additions: 8, deletions: 0 })).toBe(true);
  });
});
