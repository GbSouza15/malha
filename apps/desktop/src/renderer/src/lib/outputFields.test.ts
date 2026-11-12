import { describe, expect, it } from "vitest";
import { TEMPLATES } from "@malha/templates";
import { isValidFieldName, nameFromQuestion, outputFieldsOf, readFields, REVIEW_EXAMPLE, toFieldName, writeFields } from "./outputFields";

describe("readFields / writeFields", () => {
  it("vazio = sem schema", () => {
    expect(readFields(undefined)).toEqual([]);
    expect(writeFields([])).toBeUndefined();
  });

  it("monta o schema com os tipos da tela, todos obrigatórios", () => {
    expect(writeFields(REVIEW_EXAMPLE)).toEqual({
      type: "object",
      properties: {
        aprovado: { type: "boolean", description: "O trabalho está bom para seguir?" },
        problemas: { type: "array", items: { type: "string" }, description: "O que precisa ser corrigido? (vazio se estiver aprovado)" },
      },
      required: ["aprovado", "problemas"],
    });
  });

  it("ida e volta mantém os campos", () => {
    expect(readFields(writeFields(REVIEW_EXAMPLE))).toEqual(REVIEW_EXAMPLE);
  });

  it("campos sem nome, com nome inválido ou repetidos ficam de fora", () => {
    const schema = writeFields([
      { name: "", type: "boolean", description: "" },
      { name: "1x", type: "string", description: "" },
      { name: "ok", type: "boolean", description: "" },
      { name: "ok", type: "number", description: "" },
    ]);
    expect(schema).toEqual({ type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] });
  });

  it("um campo em formato próprio (lista de objetos) é mantido como está", () => {
    const issues = { type: "array", items: { type: "object", properties: { severity: { enum: ["a", "b"] } } } };
    const fields = readFields({ type: "object", properties: { approved: { type: "boolean" }, issues } })!;
    expect(fields.map((f) => f.type)).toEqual(["boolean", "other"]);
    expect((writeFields(fields)!.properties as Record<string, unknown>).issues).toEqual(issues);
  });

  it("schema que não é um objeto com properties vai para o editor de JSON", () => {
    expect(readFields({ anyOf: [] })).toBeNull();
  });

  it("os modelos prontos abrem como lista e não perdem nada ao salvar", () => {
    for (const t of TEMPLATES) {
      for (const n of t.graph.nodes) {
        if (n.type !== "agent" || !n.outputSchema) continue;
        const fields = readFields(n.outputSchema);
        expect(fields, `${t.id}/${n.id}`).not.toBeNull();
        expect(writeFields(fields!)!.properties).toEqual(n.outputSchema.properties);
      }
    }
  });
});

describe("nomes de campo", () => {
  it("só letras sem acento, números e _", () => {
    expect(isValidFieldName("aprovado")).toBe(true);
    expect(isValidFieldName("tem_erro2")).toBe(true);
    expect(isValidFieldName("está ok")).toBe(false);
    expect(isValidFieldName("2x")).toBe(false);
  });

  it("sugere um nome válido a partir do texto", () => {
    expect(toFieldName("Está aprovado?")).toBe("Esta_aprovado");
    expect(toFieldName("2 erros")).toBe("_2_erros");
  });

  it("tira um nome curto da pergunta", () => {
    expect(nameFromQuestion("O código está aprovado?")).toBe("codigo_aprovado");
    expect(nameFromQuestion("Quantos testes falharam?")).toBe("testes_falharam");
    expect(nameFromQuestion("Qual é a linguagem principal do projeto?")).toBe("linguagem_principal_projeto");
    expect(nameFromQuestion("?")).toBe("");
  });
});

describe("outputFieldsOf", () => {
  it("lista os campos de cada tipo de etapa", () => {
    expect(outputFieldsOf({ type: "agent", outputSchema: writeFields(REVIEW_EXAMPLE) }).map((f) => f.name)).toEqual(["aprovado", "problemas"]);
    expect(outputFieldsOf({ type: "gate" })).toEqual([{ name: "approved", type: "boolean" }]);
    expect(outputFieldsOf({ type: "command" }).map((f) => f.name)).toContain("exitCode");
    expect(outputFieldsOf({ type: "router" })).toEqual([]);
  });
});
