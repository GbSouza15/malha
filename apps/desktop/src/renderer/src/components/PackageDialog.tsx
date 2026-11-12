import { Bot, FolderOpen, GraduationCap, Package, Plug, TriangleAlert, Workflow } from "lucide-react";
import { useEffect, useState } from "react";
import { create } from "zustand";
import type { ImportPlan, MalhaPackage, PackageExportArgs } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { openRecentDocument } from "../lib/commands";
import { t } from "../lib/i18n";
import { useAgents } from "../state/agents";
import { useLibrary } from "../state/library";
import { useMcp } from "../state/mcp";
import { currentProject } from "../state/projects";
import { useUi } from "../state/ui";

// Pacotes .malha: exportar (um pipeline, um agente, um projeto) e importar com uma prévia do que entra e dos avisos.

const errorText = (err: unknown) => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(err));

interface PackagesState {
  preview: { text: string; pkg: MalhaPackage; plan: ImportPlan } | null;
  busy: boolean;
  open(text?: string): Promise<void>;
  close(): void;
}

export const usePackages = create<PackagesState>((set) => ({
  preview: null,
  busy: false,
  async open(text) {
    try {
      const res = await bridge.packages.open(text);
      if (res) set({ preview: res });
    } catch (err) {
      useUi.getState().notify({ kind: "error", text: t("Não foi possível abrir o pacote: {error}", { error: errorText(err) }) });
    }
  },
  close: () => set({ preview: null }),
}));

/** Exporta e avisa onde ficou. */
export async function exportPackage(what: PackageExportArgs): Promise<void> {
  try {
    const path = await bridge.packages.export(what);
    if (path) useUi.getState().notify({ kind: "info", text: t("Pacote salvo em {path}. Pode mandar para quem quiser: ele não leva chaves nem pastas do seu computador.", { path }) });
  } catch (err) {
    useUi.getState().notify({ kind: "error", text: t("Não foi possível exportar: {error}", { error: errorText(err) }) });
  }
}

export function PackageDialog() {
  const preview = usePackages((s) => s.preview);
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (preview) {
      setFolder(currentProject()?.repo ?? "");
      setError(null);
    }
  }, [preview]);
  if (!preview) return null;
  const { pkg, plan } = preview;
  const project = currentProject();
  const newAgents = plan.agents.filter((a) => !a.reuse);

  const doImport = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await bridge.packages.import({ text: preview.text, folder, projectId: project?.id ?? null });
      usePackages.getState().close();
      void useAgents.getState().load();
      void useLibrary.getState().load();
      void useMcp.getState().load();
      const parts = [
        res.pipelines.length === 1 ? t("1 pipeline") : t("{n} pipelines", { n: res.pipelines.length }),
        res.agentsCreated === 1 ? t("1 agente novo") : t("{n} agentes novos", { n: res.agentsCreated }),
        ...(res.lessons ? [res.lessons === 1 ? t("1 lição") : t("{n} lições", { n: res.lessons })] : []),
        ...(res.toolsCreated ? [res.toolsCreated === 1 ? t("1 ferramenta") : t("{n} ferramentas", { n: res.toolsCreated })] : []),
      ];
      useUi.getState().notify({ kind: "info", text: t("Importado: {what}.", { what: parts.join(", ") }) });
      if (res.toolsPending.length) useUi.getState().notify({ kind: "error", text: t("Preencha as chaves de {tools} em Ferramentas antes de usar.", { tools: res.toolsPending.join(", ") }) });
      // Um pipeline só: já abre no editor
      if (res.pipelines.length === 1) {
        await openRecentDocument(res.pipelines[0]!.path);
        useUi.getState().setView("pipelines");
      } else if (res.pipelines.length === 0 && res.agentsCreated) useUi.getState().setView("agents");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && usePackages.getState().close()}>
      <div className="modal modal-wide pkg-modal" role="dialog" aria-modal="true" aria-label={t("Importar pacote")}>
        <h2>
          <Package size={18} aria-hidden /> {pkg.name}
        </h2>
        {pkg.description && <p className="muted">{pkg.description}</p>}

        {plan.warnings.length > 0 && (
          <div className="pkg-warnings">
            {plan.warnings.map((w) => (
              <p key={w}>
                <TriangleAlert size={14} aria-hidden /> {t(w)}
              </p>
            ))}
          </div>
        )}

        <div className="pkg-sections">
          {plan.pipelines.length > 0 && (
            <section>
              <span className="section-label">
                <Workflow size={13} aria-hidden /> {t("Pipelines")}
              </span>
              <ul>
                {plan.pipelines.map((p) => (
                  <li key={p.name}>
                    {p.name} <span className="muted">· {p.steps === 1 ? t("1 etapa") : t("{n} etapas", { n: p.steps })}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {plan.agents.length > 0 && (
            <section>
              <span className="section-label">
                <Bot size={13} aria-hidden /> {t("Agentes")}
              </span>
              <ul>
                {plan.agents.map((a) => {
                  const full = pkg.agents.find((x) => x.ref === a.ref)!;
                  return (
                    <li key={a.ref}>
                      {a.name} <span className="muted">· {a.reuse ? t("já existe aqui: usa o seu") : t("novo")} · {full.provider === "codex" ? "Codex" : "Claude"}</span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {plan.tools.length > 0 && (
            <section>
              <span className="section-label">
                <Plug size={13} aria-hidden /> {t("Ferramentas externas")}
              </span>
              <ul>
                {plan.tools.map((tool) => (
                  <li key={tool.ref}>
                    {tool.name} <span className="muted">· {tool.reuse ? t("já existe aqui") : t("nova")}</span>
                    {!tool.reuse && <code className="pkg-cmd">{tool.runs}</code>}
                    {tool.needs.length > 0 && <span className="field-hint">{t("Vai pedir: {keys}", { keys: tool.needs.join(", ") })}</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {plan.lessons > 0 && (
            <p className="pkg-lessons">
              <GraduationCap size={14} aria-hidden /> {plan.lessons === 1 ? t("1 lição vem junto") : t("{n} lições vêm junto", { n: plan.lessons })}
            </p>
          )}
        </div>

        {newAgents.length > 0 && (
          <label className="field">
            <span className="field-label">{t("Pasta onde os agentes novos trabalham")}</span>
            <div className="row">
              <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={t("Documentos")} spellCheck={false} />
              <button
                type="button"
                onClick={async () => {
                  const dir = await bridge.pickDirectory();
                  if (dir) setFolder(dir);
                }}
              >
                <FolderOpen size={14} aria-hidden /> {t("Escolher…")}
              </button>
            </div>
            <span className="field-hint">{project ? t("Entram no projeto {name}.", { name: project.name }) : t("Entram como agentes gerais (sem projeto).")}</span>
          </label>
        )}
        {error && <p className="field-error">{error}</p>}
        <div className="modal-actions">
          <button onClick={() => usePackages.getState().close()}>{t("Cancelar")}</button>
          <button className="primary" disabled={busy} onClick={() => void doImport()}>
            {busy ? t("Importando…") : t("Importar")}
          </button>
        </div>
      </div>
    </div>
  );
}
