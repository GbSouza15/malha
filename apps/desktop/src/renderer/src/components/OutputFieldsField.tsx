import { Plus, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  FIELD_TYPE_LABEL,
  isValidFieldName,
  nameFromQuestion,
  readFields,
  REVIEW_EXAMPLE,
  toFieldName,
  writeFields,
  type OutputField,
  type OutputFieldType,
} from "../lib/outputFields";
import { t } from "../lib/i18n";

/** Enquanto digita: tira acento e troca espaço por _, sem cortar o _ do fim (o usuário ainda está escrevendo). */
const typingName = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, "_")
    .replace(/[^A-Za-z0-9_]/g, "");

/** `auto`: o nome ainda acompanha a pergunta (o usuário não o editou). */
type Draft = OutputField & { auto?: boolean };

/**
 * Perguntas que o agente responde ao terminar, em vez de escrever JSON Schema. Por baixo, cada pergunta
 * é um campo do `outputSchema` (a pergunta vai na descrição); as ligações que saem dele escolhem o
 * caminho pelas respostas. `jsonEditor` é o editor de JSON livre, para schemas que a lista não representa.
 */
export function OutputFieldsField({
  value,
  onChange,
  jsonEditor,
}: {
  value: Record<string, unknown> | undefined;
  onChange: (schema: Record<string, unknown> | undefined) => void;
  jsonEditor: ReactNode;
}) {
  const initial = readFields(value);
  const [fields, setFields] = useState<Draft[]>(initial ?? []);
  const [asJson, setAsJson] = useState(initial === null);

  const update = (next: Draft[]) => {
    setFields(next);
    onChange(writeFields(next));
  };
  const patch = (i: number, p: Partial<Draft>) => update(fields.map((f, j) => (j === i ? { ...f, ...p } : f)));

  if (asJson) {
    return (
      <div className="out-fields">
        {initial === null && (
          <p className="field-hint">{t("Esta resposta tem um formato mais complexo do que a lista de perguntas permite, então aparece em JSON.")}</p>
        )}
        {jsonEditor}
        {readFields(value) !== null && (
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              setFields(readFields(value) ?? []);
              setAsJson(false);
            }}
          >
            {t("Voltar para a lista de perguntas")}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="out-fields">
      {fields.map((f, i) => {
        const dup = f.name !== "" && fields.findIndex((g) => g.name === f.name) !== i;
        return (
          <div key={i} className="out-field">
            <div className="out-field-row">
              <input
                value={f.description}
                placeholder={t("Pergunta, ex.: O código está bom para seguir?")}
                aria-label={t("Pergunta")}
                onChange={(e) => {
                  const description = e.target.value;
                  patch(i, f.auto ? { description, name: nameFromQuestion(description) } : { description });
                }}
              />
              <button type="button" className="icon-btn" aria-label={t("Remover pergunta")} title={t("Remover pergunta")} onClick={() => update(fields.filter((_, j) => j !== i))}>
                <X size={14} />
              </button>
            </div>
            <div className="out-field-meta">
              <label>
                <span>{t("Resposta")}</span>
                {f.type === "other" ? (
                  <span className="out-field-other" title={t("Formato próprio (de um modelo pronto ou do JSON): mantido como está")}>
                    {t("formato próprio")}
                  </span>
                ) : (
                  <select value={f.type} onChange={(e) => patch(i, { type: e.target.value as OutputFieldType })}>
                    {Object.entries(FIELD_TYPE_LABEL).map(([type, label]) => (
                      <option key={type} value={type}>
                        {label}
                      </option>
                    ))}
                  </select>
                )}
              </label>
              <label title={t("É por este nome que as ligações escolhem o caminho (ex.: aprovado = não)")}>
                <span>{t("Nas ligações")}</span>
                <input
                  className="mono"
                  value={f.name}
                  placeholder={t("nome")}
                  spellCheck={false}
                  onChange={(e) => patch(i, { name: typingName(e.target.value), auto: false })}
                  onBlur={() => f.name && f.name !== toFieldName(f.name) && patch(i, { name: toFieldName(f.name) })}
                />
              </label>
            </div>
            {f.name !== "" && !isValidFieldName(f.name) && <span className="field-error">{t("O nome precisa começar com uma letra.")}</span>}
            {f.name === "" && <span className="field-hint">{t("Escreva a pergunta: sem nome, ela é ignorada.")}</span>}
            {dup && <span className="field-error">{t("Já existe uma pergunta com esse nome nas ligações.")}</span>}
          </div>
        );
      })}
      <div className="presets">
        <button type="button" onClick={() => setFields([...fields, { name: "", type: "boolean", description: "", auto: true }])}>
          <Plus size={14} aria-hidden /> {t("Adicionar pergunta")}
        </button>
        {fields.length === 0 && (
          <button type="button" onClick={() => update(REVIEW_EXAMPLE)}>
            {t("Usar exemplo de revisor")}
          </button>
        )}
      </div>
      <button type="button" className="link-btn" onClick={() => setAsJson(true)}>
        {t("Editar em JSON")}
      </button>
    </div>
  );
}
