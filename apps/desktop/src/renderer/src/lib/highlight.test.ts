import { describe, expect, it } from "vitest";
import { highlightLine, highlightLines, langOf, type Token } from "./highlight";

const kinds = (tokens: Token[]) => tokens.filter((t) => t.kind).map((t) => `${t.kind}:${t.text}`);

describe("langOf", () => {
  it("reconhece pela extensão", () => {
    expect(langOf("src/Pedidos/PedidoService.cs")).toBe("cs");
    expect(langOf("app/page.tsx")).toBe("ts");
    expect(langOf("db/001.SQL")).toBe("sql");
    expect(langOf("README")).toBeNull();
    expect(langOf("notas.txt")).toBeNull();
  });
});

describe("highlightLine", () => {
  it("C#: palavra-chave, tipo, função, texto e comentário", () => {
    const { tokens } = highlightLine("cs", '    public async Task<Pedido> Buscar(int id) => await _db.Find("x"); // busca');
    expect(kinds(tokens)).toEqual(["kw:public", "kw:async", "type:Task", "type:Pedido", "fn:Buscar", "type:int", "kw:await", "fn:Find", 'str:"x"', "com:// busca"]);
  });

  it("não perde nenhum caractere", () => {
    const line = 'const total = itens.reduce((s, i) => s + i.preco * 2, 0); /* soma */ "a\\"b"';
    expect(highlightLine("ts", line).tokens.map((t) => t.text).join("")).toBe(line);
  });

  it("número e texto com aspa escapada", () => {
    expect(kinds(highlightLine("ts", 'x = 0x1F + 3.5e2; s = "a\\"b";').tokens)).toEqual(["num:0x1F", "num:3.5e2", 'str:"a\\"b"']);
  });

  it("SQL ignora maiúsculas nas palavras-chave", () => {
    expect(kinds(highlightLine("sql", "SELECT id FROM pedidos WHERE total > 10 -- caros").tokens)).toEqual(["kw:SELECT", "kw:FROM", "kw:WHERE", "num:10", "com:-- caros"]);
  });

  it("marcação: tag, atributo e valor", () => {
    expect(kinds(highlightLine("html", '<div class="x">oi</div>').tokens)).toEqual(["tag:<div", "attr:class", 'str:"x"', "tag:>", "tag:</div>"]);
  });

  it("sem linguagem: a linha inteira, sem cor", () => {
    expect(highlightLine(null, "qualquer coisa").tokens).toEqual([{ text: "qualquer coisa" }]);
  });
});

describe("highlightLines", () => {
  it("o comentário de bloco continua na linha seguinte", () => {
    const [a, b, c] = highlightLines("cs", ["int a; /* começa", "ainda comentário", "fim */ return a;"]);
    expect(kinds(a!)).toEqual(["type:int", "com:/* começa"]);
    expect(kinds(b!)).toEqual(["com:ainda comentário"]);
    expect(kinds(c!)).toEqual(["com:fim */", "kw:return"]);
  });

  it("texto de várias linhas em Python", () => {
    const [, b, c] = highlightLines("py", ['x = """', "dentro", '""" + y']);
    expect(kinds(b!)).toEqual(["str:dentro"]);
    expect(kinds(c!)).toEqual(['str:"""']);
  });
});
