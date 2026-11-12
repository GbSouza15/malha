// Tradução entre o JSON Schema da saída de um agente (`outputSchema`) e a lista de campos da tela.
// A tela edita só o nível de cima (nome, tipo, descrição); um campo num formato que ela não conhece
// (ex.: lista de objetos) é mantido como está.

import { t } from "./i18n";

export type OutputFieldType = "boolean" | "string" | "number" | "list" | "other";

export interface OutputField {
  name: string;
  type: OutputFieldType;
  description: string;
  /** Schema original de um campo "other", devolvido sem mudança. */
  raw?: Record<string, unknown>;
}

export const FIELD_TYPE_LABEL: Record<Exclude<OutputFieldType, "other">, string> = {
  boolean: t("Sim / não"),
  string: t("Texto"),
  number: t("Número"),
  list: t("Lista de textos"),
};

/** Nome que dá para usar numa condição de ligação: letras, números e _ (sem espaço nem acento). */
export const isValidFieldName = (name: string) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);

/** Sugestão de nome a partir do que foi digitado: "Está aprovado?" → "esta_aprovado". */
export function toFieldName(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/^(\d)/, "_$1");
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function fieldType(prop: Record<string, unknown>): OutputFieldType {
  if (prop.type === "boolean") return "boolean";
  if (prop.type === "string" && !prop.enum) return "string";
  if (prop.type === "number" || prop.type === "integer") return "number";
  if (prop.type === "array" && isObject(prop.items) && prop.items.type === "string" && Object.keys(prop.items).length === 1) return "list";
  return "other";
}

/**
 * Campos de um schema; `null` se o schema não é um objeto simples com `properties`
 * (aí a tela mostra o JSON para edição direta).
 */
export function readFields(schema: Record<string, unknown> | undefined): OutputField[] | null {
  if (!schema) return [];
  if (schema.type !== "object" || !isObject(schema.properties)) return null;
  return Object.entries(schema.properties).map(([name, prop]) => {
    const p = isObject(prop) ? prop : {};
    const type = fieldType(p);
    const description = typeof p.description === "string" ? p.description : "";
    return type === "other" ? { name, type, description, raw: p } : { name, type, description };
  });
}

/** Schema dos campos (todos obrigatórios); `undefined` sem campos. Campos sem nome válido ficam de fora. */
export function writeFields(fields: OutputField[]): Record<string, unknown> | undefined {
  const valid = fields.filter((f, i) => isValidFieldName(f.name) && fields.findIndex((g) => g.name === f.name) === i);
  if (valid.length === 0) return undefined;
  const properties: Record<string, unknown> = {};
  for (const f of valid) {
    const desc = f.description.trim() ? { description: f.description.trim() } : {};
    if (f.type === "other") properties[f.name] = { ...f.raw, ...desc };
    else if (f.type === "list") properties[f.name] = { type: "array", items: { type: "string" }, ...desc };
    else properties[f.name] = { type: f.type, ...desc };
  }
  return { type: "object", properties, required: valid.map((f) => f.name) };
}

const STOPWORDS = new Set(
  "o a os as um uma de do da dos das em no na nos nas para pra por com e ou que se ele ela foi esta estao tem ha qual quais quanto quantos quantas como ja ainda isso este essa seu sua the is are".split(
    " ",
  ),
);

/** Nome curto a partir da pergunta: "O código está aprovado?" → "codigo_aprovado" (até 3 palavras). */
export function nameFromQuestion(question: string): string {
  const words = toFieldName(question.toLowerCase())
    .split("_")
    .filter((w) => w && !STOPWORDS.has(w));
  return toFieldName(words.slice(0, 3).join("_"));
}

/** Exemplo pronto: um revisor que aprova ou não e lista os problemas. */
export const REVIEW_EXAMPLE: OutputField[] = [
  { name: "aprovado", type: "boolean", description: t("O trabalho está bom para seguir?") },
  { name: "problemas", type: "list", description: t("O que precisa ser corrigido? (vazio se estiver aprovado)") },
];

/** Campos que cada tipo de etapa entrega, para sugerir nas condições das ligações. */
export function outputFieldsOf(spec: { type: string; outputSchema?: Record<string, unknown> }): Array<{ name: string; type: OutputFieldType }> {
  switch (spec.type) {
    case "agent":
      return (readFields(spec.outputSchema) ?? []).map(({ name, type }) => ({ name, type }));
    case "command":
      return [
        { name: "ok", type: "boolean" },
        { name: "exitCode", type: "number" },
        { name: "timedOut", type: "boolean" },
        { name: "stdout", type: "string" },
        { name: "stderr", type: "string" },
      ];
    case "check":
      return [
        { name: "passou", type: "boolean" },
        { name: "piorou", type: "boolean" },
        { name: "melhorou", type: "boolean" },
        { name: "problemas", type: "list" },
        { name: "resumo", type: "string" },
      ];
    case "gate":
      return [{ name: "approved", type: "boolean" }];
    case "join":
      return [{ name: "ok", type: "boolean" }];
    default:
      return [];
  }
}
