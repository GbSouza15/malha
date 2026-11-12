import { useEffect, useState } from "react";
import { CATEGORY_LABEL, TEMPLATES, type Template } from "@malha/templates";
import { bridge } from "../lib/bridge";
import { openTemplate } from "../lib/commands";
import { t } from "../lib/i18n";
import { mergeTemplates } from "../lib/templates";
import { useAccount } from "../state/account";
import { useUi } from "../state/ui";

/** Galeria de modelos: funciona offline com os embutidos e abre o pipeline no editor para ajustar antes de executar. */
export function TemplatesDialog() {
  const open = useUi((s) => s.templatesOpen);
  const setOpen = useUi((s) => s.setTemplates);
  const notify = useUi((s) => s.notify);
  const configured = useAccount((s) => s.status?.configured ?? false);
  const [templates, setTemplates] = useState<Template[]>(TEMPLATES);

  useEffect(() => {
    if (!open || !configured) return;
    let live = true;
    void bridge.templates.remote().then((remote) => live && setTemplates(mergeTemplates(TEMPLATES, remote)));
    return () => {
      live = false;
    };
  }, [open, configured]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  if (!open) return null;

  const use = (tpl: Template) => {
    if (!openTemplate(tpl.graph)) return;
    setOpen(false);
    notify({ kind: "info", text: t('Modelo "{title}" aberto. Ajuste os agentes ao seu projeto e salve para guardar a sua versão.', { title: t(tpl.title) }) });
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="modal modal-wide" role="dialog" aria-modal="true" aria-label={t("Modelos de pipeline")}>
        <h2>{t("Modelos de pipeline")}</h2>
        <p className="muted">{t("Pontos de partida prontos. Abrir um modelo não executa nada: você ajusta e decide quando rodar.")}</p>
        <div className="templates">
          {templates.map((tpl) => (
            <article key={tpl.id} className="template" data-template={tpl.id}>
              <div className="template-main">
                <div>
                  <strong>{t(tpl.title)}</strong> <span className="chip">{t(CATEGORY_LABEL[tpl.category])}</span>{" "}
                  {!tpl.usesAi && <span className="chip chip-completed">{t("sem IA")}</span>}
                </div>
                <div className="template-summary">{t(tpl.summary)}</div>
                <div className="muted">
                  {t("{n} nós", { n: tpl.graph.nodes.length })}
                  {tpl.graph.limits.maxBudgetUsd !== undefined && ` · ${t("teto de US$ {v}", { v: tpl.graph.limits.maxBudgetUsd })}`}
                </div>
              </div>
              <button className="primary" onClick={() => use(tpl)}>
                {t("Usar")}
              </button>
            </article>
          ))}
        </div>
        <div className="modal-actions">
          <button onClick={() => setOpen(false)}>{t("Fechar")}</button>
        </div>
      </div>
    </div>
  );
}
