import { create } from "zustand";
import type { ConnectorId, Project, ProjectInput, ProjectTeam, ProjectWork, ReceiptCheckKind } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { t } from "../lib/i18n";
import { insideFolder } from "../lib/projectPath";
import { loadPref, savePref } from "../lib/prefs";
import { onRunFinished, useRun } from "./run";
import { useUi } from "./ui";
import { errorText } from "../lib/errors";

// Os projetos e o que está selecionado. "Todos os projetos" (nenhum selecionado) mostra tudo; com um projeto
// selecionado, as áreas mostram o que é dele (os agentes gerais continuam à mão).

interface ProjectsState {
  list: Project[];
  loaded: boolean;
  currentId: string | null;
  status: Record<string, { git: boolean; commitsSince: number | null }>;
  /** O mapeador em andamento (para recarregar quando terminar). */
  mapping: { projectId: string; runId: string } | null;
  error: string | null;
  load(): Promise<void>;
  select(id: string | null): void;
  save(input: ProjectInput): Promise<Project | null>;
  remove(id: string): Promise<void>;
  setMemory(id: string, memory: string): Promise<void>;
  /** Troca o time da Conversa do projeto (`null` volta ao padrão). Devolve se deu certo. */
  setTeam(id: string, team: ProjectTeam | null): Promise<boolean>;
  setChecks(id: string, kinds: ReceiptCheckKind[]): Promise<boolean>;
  setConnectors(id: string, connectors: ConnectorId[]): Promise<boolean>;
  setWork(id: string, work: ProjectWork): Promise<boolean>;
  map(id: string): Promise<void>;
  loadStatus(id: string): Promise<void>;
}


export const useProjects = create<ProjectsState>((set, get) => ({
  list: [],
  loaded: false,
  currentId: loadPref("malha.project") || null,
  status: {},
  mapping: null,
  error: null,

  async load() {
    try {
      const list = await bridge.projects.list();
      const keep = get().currentId && list.some((p) => p.id === get().currentId) ? get().currentId : null;
      set({ list, loaded: true, currentId: keep });
    } catch (err) {
      set({ loaded: true, error: errorText(err) });
    }
  },
  select(id) {
    savePref("malha.project", id ?? "");
    set({ currentId: id });
  },
  async save(input) {
    set({ error: null });
    try {
      const p = await bridge.projects.save(input);
      set({ list: [...get().list.filter((x) => x.id !== p.id), p].sort((a, b) => a.createdAt.localeCompare(b.createdAt)) });
      return p;
    } catch (err) {
      set({ error: errorText(err) });
      return null;
    }
  },
  async remove(id) {
    try {
      await bridge.projects.remove(id);
      if (get().currentId === id) get().select(null);
      set({ list: get().list.filter((p) => p.id !== id) });
    } catch (err) {
      set({ error: errorText(err) });
    }
  },
  async setMemory(id, memory) {
    try {
      const p = await bridge.projects.setMemory(id, memory);
      set({ list: get().list.map((x) => (x.id === id ? p : x)) });
      useUi.getState().notify({ kind: "info", text: t("Memória do projeto salva.") });
    } catch (err) {
      set({ error: errorText(err) });
    }
  },
  async setTeam(id, team) {
    try {
      const p = await bridge.projects.setTeam(id, team);
      set({ list: get().list.map((x) => (x.id === id ? p : x)) });
      return true;
    } catch (err) {
      useUi.getState().notify({ kind: "error", text: errorText(err) });
      return false;
    }
  },
  async setChecks(id, kinds) {
    try {
      const p = await bridge.projects.setChecks(id, kinds);
      set({ list: get().list.map((x) => (x.id === id ? p : x)) });
      return true;
    } catch (err) {
      useUi.getState().notify({ kind: "error", text: errorText(err) });
      return false;
    }
  },
  async setWork(id, work) {
    try {
      const p = await bridge.projects.setWork(id, work);
      set({ list: get().list.map((x) => (x.id === id ? p : x)) });
      return true;
    } catch (err) {
      useUi.getState().notify({ kind: "error", text: errorText(err) });
      return false;
    }
  },
  async setConnectors(id, connectors) {
    try {
      const p = await bridge.projects.setConnectors(id, connectors);
      set({ list: get().list.map((x) => (x.id === id ? p : x)) });
      return true;
    } catch (err) {
      useUi.getState().notify({ kind: "error", text: errorText(err) });
      return false;
    }
  },
  async map(id) {
    set({ error: null });
    const run = useRun.getState();
    run.expect();
    try {
      const { runId } = await bridge.projects.map(id);
      run.adopt(runId);
      set({ mapping: { projectId: id, runId } });
    } catch (err) {
      run.giveUp();
      useUi.getState().notify({ kind: "error", text: errorText(err) });
    }
  },
  async loadStatus(id) {
    try {
      const s = await bridge.projects.status(id);
      set({ status: { ...get().status, [id]: s } });
    } catch {
      /* sem status, a tela segue */
    }
  },
}));

/** O projeto selecionado (ou null em "Todos os projetos"). */
export const currentProject = (): Project | null => {
  const s = useProjects.getState();
  return s.list.find((p) => p.id === s.currentId) ?? null;
};
export const useCurrentProject = (): Project | null => useProjects((s) => s.list.find((p) => p.id === s.currentId) ?? null);

/** O projeto de um agente (pelo id). */
export const useProjectById = (id: string | undefined): Project | null => useProjects((s) => (id ? (s.list.find((p) => p.id === id) ?? null) : null));

/** A pasta está no projeto selecionado? (sem projeto selecionado, tudo conta) */
export const inCurrentProject = (path: string | undefined | null): boolean => {
  const p = currentProject();
  return !p || insideFolder(path, p.repo);
};

// Quando o mapeador termina (mesmo por trás de outra execução), a memória nova aparece
useProjects.subscribe((st, prev) => {
  const m = st.mapping;
  if (!m || m.runId === prev.mapping?.runId) return;
  onRunFinished(m.runId, (e) => {
    if (useProjects.getState().mapping?.runId !== m.runId) return;
    const s = { status: e.status };
    const before = useProjects.getState().list.find((p) => p.id === m.projectId)?.memoryAt;
    useProjects.setState({ mapping: null });
    // A memória é gravada logo depois do fim da execução: espera ela chegar (até uns 6 s)
    void (async () => {
      for (let i = 0; i < 8; i++) {
        await useProjects.getState().load();
        if (s.status !== "completed" || useProjects.getState().list.find((p) => p.id === m.projectId)?.memoryAt !== before) break;
        await new Promise((r) => setTimeout(r, 750));
      }
      await useProjects.getState().loadStatus(m.projectId);
    })();
    useUi.getState().notify(s.status === "completed" ? { kind: "info", text: t("Memória do projeto pronta.") } : { kind: "error", text: t("O mapeamento não terminou; a memória anterior continua.") });
  });
});
