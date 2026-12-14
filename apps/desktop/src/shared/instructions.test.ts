import { describe, expect, it } from "vitest";
import { instructionParts, instructionSections, instructionTooShort, readImproved } from "./instructions";

const full = `Revisa as mudanças em C# antes de subirem, sem alterar nenhum arquivo.

Como trabalha
- Lê o diff da sessão.
- Confere nulos e tratamento de erro.

O que devolve
- Os achados do mais grave ao menos grave.

O que não faz
- Não edita código.`;

describe("instruções do agente", () => {
  it("uma linha só tem o que ele faz", () => {
    expect(instructionParts("Revisa meu código C# antes de eu subir.")).toEqual({ does: true, how: false, returns: false, limits: false });
  });

  it("acha as quatro partes pelos títulos", () => {
    expect(instructionParts(full)).toEqual({ does: true, how: true, returns: true, limits: true });
  });

  it("acha as partes por palavras comuns, sem títulos", () => {
    const p = instructionParts("Primeiro lê o código e depois responde com uma lista dos problemas. Não altera nada.");
    expect(p).toEqual({ does: true, how: true, returns: true, limits: true });
  });

  it("em inglês também", () => {
    const p = instructionParts("Reviews the diff. First reads the code, then replies with a report. Never edits files.");
    expect(p).toEqual({ does: true, how: true, returns: true, limits: true });
  });

  it("vazio não tem nada e não avisa de tamanho", () => {
    expect(instructionParts("   ").does).toBe(false);
    expect(instructionTooShort("", "ask")).toBeNull();
  });

  it("curto depende do modo: quem mexe no código precisa de mais", () => {
    const text = "Revisa meu código C# antes de eu subir.";
    expect(instructionTooShort(text, "readonly")).toBe(8);
    expect(instructionTooShort(full, "readonly")).toBeNull();
    expect(instructionTooShort(full, "ask")).toBe(instructionTooShort(full, "ask"));
  });

  it("separa a proposta em blocos com título", () => {
    const s = instructionSections(full);
    expect(s[0]).toEqual({ lines: ["Revisa as mudanças em C# antes de subirem, sem alterar nenhum arquivo."] });
    expect(s[1]).toEqual({ title: "Como trabalha", lines: ["Lê o diff da sessão.", "Confere nulos e tratamento de erro."] });
    expect(s.map((x) => x.title)).toEqual([undefined, "Como trabalha", "O que devolve", "O que não faz"]);
  });

  it("aceita títulos em Markdown", () => {
    expect(instructionSections("## Passos\n- um")).toEqual([{ title: "Passos", lines: ["um"] }]);
  });

  it("valida a saída da IA", () => {
    expect(() => readImproved({})).toThrow(/não devolveu/);
    const out = readImproved({ purpose: " x ", when: "  no fim  de cada mudança ", mode: "nada", read: ["README.md", 3] });
    expect(out).toEqual({ purpose: "x", when: "no fim de cada mudança", mode: "ask", read: ["README.md"] });
    expect(readImproved({ purpose: "x", mode: "readonly" }).mode).toBe("readonly");
  });
});
