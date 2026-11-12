import { describeOther, readTools, TOOLS, writeTools } from "../lib/tools";
import { t } from "../lib/i18n";

const PRESETS = [
  { label: t("Só ler"), tools: ["Read", "Glob", "Grep"] },
  { label: t("Ler e editar"), tools: ["Read", "Glob", "Grep", "Edit", "Write"] },
];

/**
 * O que o agente faz sem perguntar, em português. O que ficar desmarcado ele pede na hora
 * (modo "Me perguntar"). Entradas que a tela não edita (regras de comando, MCP) são mantidas.
 */
export function ToolsField({ value, onChange }: { value: string[]; onChange: (tools: string[]) => void }) {
  const sel = readTools(value);
  const toggle = (name: string, on: boolean) => {
    const tools = new Set(sel.tools);
    if (on) tools.add(name);
    else tools.delete(name);
    onChange(writeTools({ ...sel, tools }));
  };

  return (
    <div className="tools-field">
      <div className="presets">
        {PRESETS.map((p) => (
          <button key={p.label} type="button" onClick={() => onChange(writeTools({ ...sel, tools: new Set(p.tools) }))}>
            {p.label}
          </button>
        ))}
      </div>
      <div className="tool-list">
        {TOOLS.map((tool) => (
          <label key={tool.name} className="check tool-check">
            <input type="checkbox" checked={sel.tools.has(tool.name)} onChange={(e) => toggle(tool.name, e.target.checked)} />
            <span>
              <strong>{tool.label}</strong>
              <span className="field-hint">{tool.hint}</span>
            </span>
          </label>
        ))}
      </div>
      {sel.others.length > 0 && <p className="field-hint">{t("Também liberado: {list}.", { list: sel.others.map(describeOther).join(", ") })}</p>}
    </div>
  );
}
