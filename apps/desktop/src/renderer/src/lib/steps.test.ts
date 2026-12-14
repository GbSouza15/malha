import { describe, expect, it } from "vitest";
import { stepLabel, stepLines } from "./steps";

describe("stepLines", () => {
  it("junta leituras seguidas e conta arquivos diferentes", () => {
    const lines = stepLines(["Read C:\\app\\src\\a.ts", "Read C:\\app\\src\\b.ts", "Read C:\\app\\src\\a.ts", "Edit C:\\app\\src\\a.ts"]);
    expect(lines).toHaveLength(2);
    expect(stepLabel(lines[0]!)).toBe("Leu 2 arquivos");
    expect(lines[0]!.raw).toHaveLength(3);
    expect(lines[1]).toMatchObject({ kind: "edit", verb: "Editou", target: "a.ts" });
  });

  it("a conversa compactada aparece com o antes e o depois", () => {
    const [line] = stepLines(["Compact 20441 1551"]);
    expect([stepLabel(line!), line!.target]).toEqual(["Compactou a conversa", "20 mil → 2 mil tokens"]);
    expect(stepLines(["Compact"])[0]!.target).toBe("");
  });

  it("uma leitura só mostra o nome do arquivo", () => {
    const [line] = stepLines(["Read /home/x/ListaPedidos.tsx"]);
    expect(stepLabel(line!)).toBe("Leu");
    expect(line!.target).toBe("ListaPedidos.tsx");
  });

  it("comandos, criação e buscas", () => {
    const lines = stepLines(["Write src/Paginacao.tsx", "Bash pnpm test --filter pedidos", "Grep useState", "Glob **/*.tsx"]);
    expect(lines.map((l) => [stepLabel(l), l.target])).toEqual([
      ["Criou", "Paginacao.tsx"],
      ["Rodou", "pnpm test --filter pedidos"],
      ["Buscou 2 vezes", ""],
    ]);
  });

  it("ferramenta desconhecida e de MCP aparecem pelo nome", () => {
    const lines = stepLines(["mcp__github__create_issue {\"title\":\"x\"}", "SonarQube: analisando o projeto antes de começar…"]);
    expect(lines[0]!.verb).toBe("github create_issue");
    expect(lines[1]).toMatchObject({ kind: "other", verb: "SonarQube: analisando o projeto antes de começar…", target: "" });
  });
});

describe("passos do time", () => {
  it("chamar alguém do time não vira passo (já aparece como bloco); as conferências têm nome legível", () => {
    const lines = stepLines(["mcp__malha__chamar_ag-c1327e65 {}", "mcp__malha__conferir_codigo", "mcp__malha__conferir_app"]);
    expect(lines.map((l) => l.verb)).toEqual(["Conferiu o código no SonarQube", "Conferiu o app no ZAP, sem ataques"]);
  });
});
