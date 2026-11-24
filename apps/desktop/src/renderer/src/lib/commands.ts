import type { Graph } from "@malha/graph-schema";
import { useEditor } from "../state/editor";
import { currentProject } from "../state/projects";
import { useLibrary } from "../state/library";
import { useRun } from "../state/run";
import { useUi } from "../state/ui";
import { bridge } from "./bridge";
import { flowToGraphInput, validateGraph, type Validation } from "./flow";
import { dropDuplicateReturns } from "./legacyReview";
import { t } from "./i18n";
import { loadPref } from "./prefs";

/** Valida o documento em edição como ele seria gravado. */
/** Só uma etapa, sozinha: o resto do pipeline nem precisa estar pronto. O id próprio impede "retomar" no pipeline inteiro. */
export function stepValidation(nodeId: string): Validation {
  const { meta, nodes } = useEditor.getState();
  return validateGraph(flowToGraphInput({ ...meta, id: `${meta.id}--etapa`, entry: nodeId, annotations: undefined }, nodes.filter((n) => n.id === nodeId), []));
}

export function currentValidation(): Validation {
  const { meta, nodes, edges } = useEditor.getState();
  return validateGraph(flowToGraphInput(meta, nodes, edges));
}

export const confirmDiscard = () =>
  !useEditor.getState().dirty || window.confirm(t("Há alterações não salvas. Descartar e continuar?"));

/** "Corrija N problema(s) antes de …", no singular ou no plural. */
const fixFirst = (n: number, before: "salvar" | "retomar") =>
  before === "salvar"
    ? n === 1
      ? t("Corrija 1 problema antes de salvar.")
      : t("Corrija {n} problemas antes de salvar.", { n })
    : n === 1
      ? t("Corrija 1 problema antes de retomar.")
      : t("Corrija {n} problemas antes de retomar.", { n });

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function newDocument(): void {
  if (confirmDiscard()) useEditor.getState().newGraph();
}

/** Valida o texto de um arquivo de pipeline e o carrega no editor. `path` é null quando o arquivo não tem caminho conhecido. */
function loadFromText(text: string, path: string | null): void {
  const { notify } = useUi.getState();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return notify({ kind: "error", text: t("O arquivo não é um JSON válido.") });
  }
  let res = validateGraph(json);
  // Ligação comum de volta ao lado da revisão com volta: o arquivo abre sem ela (e loadGraph avisa e marca para salvar).
  if (!res.ok && json && typeof json === "object" && Array.isArray((json as Graph).nodes) && Array.isArray((json as Graph).edges)) {
    const clean = dropDuplicateReturns(json as Graph);
    if (clean.duplicates.length) {
      const again = validateGraph(clean.graph);
      if (again.ok) {
        useEditor.getState().loadGraph(again.graph, path, null, clean.duplicates);
        return;
      }
      res = again;
    }
  }
  if (!res.ok) {
    return notify({ kind: "error", text: t("Pipeline inválido: {issues}", { issues: res.issues.slice(0, 3).join(" · ") }) });
  }
  useEditor.getState().loadGraph(res.graph, path);
}

/** Abre um modelo da galeria no editor, como um documento ainda sem arquivo. Devolve false se o usuário desistiu. */
export function openTemplate(graph: Graph): boolean {
  if (!confirmDiscard()) return false;
  useEditor.getState().loadGraph(graph, null);
  return true;
}

export async function openDocument(): Promise<void> {
  if (!confirmDiscard()) return;
  try {
    const file = await bridge.file.open();
    if (file) loadFromText(file.text, file.path);
  } catch (err) {
    useUi.getState().notify({ kind: "error", text: t("Não foi possível abrir: {error}", { error: errText(err) }) });
  }
  void useLibrary.getState().load();
}

/** Abre um pipeline de "Meus pipelines". */
export async function openRecentDocument(path: string): Promise<void> {
  if (useEditor.getState().filePath === path) return;
  if (!confirmDiscard()) return;
  try {
    const file = await bridge.file.openRecent(path);
    loadFromText(file.text, file.path);
  } catch (err) {
    useUi.getState().notify({ kind: "error", text: t("Não foi possível abrir: {error}", { error: errText(err) }) });
    void useLibrary.getState().load(); // pode ter sido apagado ou movido
  }
}

/** Arquivo solto sobre a janela. Não há caminho conhecido: "Salvar" pede onde gravar. */
export async function openDroppedFile(file: File): Promise<void> {
  if (!/\.json$/i.test(file.name)) {
    return useUi.getState().notify({ kind: "error", text: t('"{name}" não é um pipeline (.json).', { name: file.name }) });
  }
  if (!confirmDiscard()) return;
  try {
    loadFromText(await file.text(), null);
  } catch (err) {
    useUi.getState().notify({ kind: "error", text: t("Não foi possível ler o arquivo: {error}", { error: errText(err) }) });
  }
}

/** Só grava pipelines válidos: um arquivo inválido não poderia ser aberto de novo. */
export async function saveDocument(saveAs = false): Promise<boolean> {
  const { notify, setProblems } = useUi.getState();
  const res = currentValidation();
  if (!res.ok) {
    setProblems(true);
    notify({ kind: "error", text: fixFirst(res.issues.length, "salvar") });
    return false;
  }
  const { filePath, meta, markSaved } = useEditor.getState();
  try {
    const saved = await bridge.file.save({
      path: saveAs ? undefined : (filePath ?? undefined),
      text: `${JSON.stringify(res.graph, null, 2)}\n`,
      suggestedName: `${meta.id}.json`,
    });
    if (!saved) return false;
    markSaved(saved.path);
    const project = currentProject();
    const entry = (await bridge.file.recent().catch(() => [])).find((i) => i.path.toLowerCase() === saved.path.toLowerCase());
    if (project && entry && !entry.projectId) await bridge.file.assign(entry.path, project.id).catch(() => undefined);
    void useLibrary.getState().load();
    notify({ kind: "info", text: t("Salvo em {file}", { file: saved.path }) });
    return true;
  } catch (err) {
    notify({ kind: "error", text: t("Não foi possível salvar: {error}", { error: errText(err) }) });
    return false;
  }
}

/** Guarda o pipeline em edição na nuvem (cria, ou atualiza o que foi aberto de lá). Pergunta antes de passar por cima de uma versão mais nova. */
export async function saveToCloud(overwrite = false): Promise<boolean> {
  const { notify, setProblems } = useUi.getState();
  const res = currentValidation();
  if (!res.ok) {
    setProblems(true);
    notify({ kind: "error", text: fixFirst(res.issues.length, "salvar") });
    return false;
  }
  const { cloud, markCloudSaved } = useEditor.getState();
  const out = await bridge.cloud.save({ id: cloud?.id, version: cloud?.version, graph: res.graph, overwrite });
  if (out.ok) {
    markCloudSaved({ id: out.id, version: out.version });
    notify({ kind: "info", text: t("Salvo na nuvem (versão {version}).", { version: out.version }) });
    return true;
  }
  if (out.code === "conflict" && !overwrite) {
    const again = window.confirm(
      t(
        "Este pipeline foi alterado na nuvem (em outro computador?) depois que você o abriu.\n\nOK = gravar por cima, descartando a versão da nuvem.\nCancelar = manter a da nuvem (abra-a de novo em Nuvem para ver as diferenças).",
      ),
    );
    return again ? saveToCloud(true) : false;
  }
  notify({ kind: "error", text: out.message });
  return false;
}

/** Abre um pipeline da nuvem no editor, lembrando a versão para o próximo salvamento detectar conflito. */
export async function openFromCloud(id: string): Promise<boolean> {
  const { notify } = useUi.getState();
  if (!confirmDiscard()) return false;
  const out = await bridge.cloud.open(id);
  if (!out.ok) {
    notify({ kind: "error", text: out.message });
    return false;
  }
  const checked = validateGraph(out.graph);
  if (!checked.ok) {
    notify({ kind: "error", text: t("O pipeline da nuvem é inválido: {issues}", { issues: checked.issues.slice(0, 3).join(" · ") }) });
    return false;
  }
  useEditor.getState().loadGraph(checked.graph, null, { id: out.id, version: out.version });
  return true;
}

/** Continua a run mostrada no painel usando o pipeline atual do editor (que pode ter limites ajustados). */
export async function resumeRun(): Promise<void> {
  const { notify, setProblems } = useUi.getState();
  const { runId, resume } = useRun.getState();
  if (!runId) return;
  const res = currentValidation();
  if (!res.ok) {
    setProblems(true);
    return notify({ kind: "error", text: fixFirst(res.issues.length, "retomar") });
  }
  const ok = await resume({ runId, graph: res.graph, model: loadPref("malha.model").trim() || undefined });
  if (!ok) notify({ kind: "error", text: useRun.getState().startError ?? t("Não foi possível retomar a execução.") });
}
