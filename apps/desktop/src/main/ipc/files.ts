import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { app, dialog, ipcMain, shell } from "electron";
import type { FileRef } from "@malha/engine";
import type { AgentProfile } from "@malha/conversation";
import { parseGraph, type Graph } from "@malha/graph-schema";
import { attachFromData, attachFromPath, imagePreview, MAX_ATTACHMENTS, opensSafely } from "../attachments";
import { buildPackage, localGraph, packageFileName, parsePackage, planImport, type ImportPlan, type MalhaPackage } from "../../shared/malhaPackage";
import type { PackageExportArgs, PackageImportResult } from "../../shared/api";
import type { Lesson } from "../../shared/lessons";
import { pipelineName, RecentPipelines } from "../recent";
import { IPC, type RecentPipeline, type OpenedFile } from "../../shared/api";
import { approvedPaths, assertDirectory, attachmentsRoot, getMcp, getStore, parseGraphArg, trusted } from "./context";
import { projectOrThrow } from "./projects";

// Arquivos de pipeline, pacotes .malha, anexos e diálogos de arquivo.

const MAX_GRAPH_BYTES = 5 * 1024 * 1024;

/** "Meus pipelines" da barra lateral. */
let recent: RecentPipelines | null = null;

export const getRecent = () => (recent ??= new RecentPipelines(join(app.getPath("userData"), "recent-pipelines.json")));

/** Pasta sugerida ao salvar um pipeline novo: todos juntos, fáceis de achar. */
export async function pipelinesDir(): Promise<string> {
  const dir = join(app.getPath("documents"), "Malha");
  await mkdir(dir, { recursive: true });
  return dir;
}

export function registerFiles(): void {
  ipcMain.handle(IPC.fileOpen, async (event): Promise<OpenedFile | null> => {
    const win = trusted(event);
    const res = await dialog.showOpenDialog(win, {
      title: "Abrir pipeline",
      defaultPath: await pipelinesDir(),
      properties: ["openFile"],
      filters: [{ name: "Pipeline Malha (JSON)", extensions: ["json"] }],
    });
    const path = res.filePaths[0];
    if (res.canceled || !path) return null;
    if ((await stat(path)).size > MAX_GRAPH_BYTES) throw new Error("arquivo grande demais para ser um pipeline");
    approvedPaths.add(resolve(path));
    const text = await readFile(path, "utf8");
    getRecent().add(path, pipelineName(text, basename(path)));
    return { path, text };
  });

  ipcMain.handle(
    IPC.fileSave,
    async (event, args: { path?: string; text: string; suggestedName?: string }): Promise<{ path: string } | null> => {
      const win = trusted(event);
      if (typeof args?.text !== "string" || args.text.length > MAX_GRAPH_BYTES) throw new Error("conteúdo inválido");
      let target = args.path ? resolve(args.path) : undefined;
      if (target && !approvedPaths.has(target)) target = undefined; // caminho que não veio de um diálogo
      if (!target) {
        const res = await dialog.showSaveDialog(win, {
          title: "Salvar pipeline",
          defaultPath: join(await pipelinesDir(), basename(args.suggestedName ?? "pipeline.json")),
          filters: [{ name: "Pipeline Malha (JSON)", extensions: ["json"] }],
        });
        if (res.canceled || !res.filePath) return null;
        target = resolve(res.filePath);
        approvedPaths.add(target);
      }
      await writeFile(target, args.text, "utf8");
      getRecent().add(target, pipelineName(args.text, basename(target)));
      return { path: target };
    },
  );

  ipcMain.handle(IPC.fileRecent, (event): RecentPipeline[] => (trusted(event), getRecent().list()));

  ipcMain.handle(IPC.fileAssign, (event, path: unknown, projectId: unknown): RecentPipeline[] => {
    trusted(event);
    if (typeof path !== "string" || !getRecent().has(path)) throw new Error("este arquivo não está em Meus pipelines");
    if (projectId !== null && (typeof projectId !== "string" || !getStore().getProject(projectId))) throw new Error("projeto não encontrado");
    getRecent().assign(path, projectId as string | null);
    return getRecent().list();
  });

  // ── Pacotes .malha ──
  ipcMain.handle(IPC.packageExport, async (event, what: PackageExportArgs): Promise<string | null> => {
    const win = trusted(event);
    const db = getStore();
    const allAgents = db.listAgents<AgentProfile>();
    let pipelines: Array<{ name: string; graph: Graph }> = [];
    let agents: AgentProfile[] = [];
    let name: string;
    if (what?.kind === "pipeline") {
      const graph = parseGraphArg(what.graph);
      pipelines = [{ name: graph.name, graph }];
      name = graph.name;
    } else if (what?.kind === "agent") {
      const a = allAgents.find((x) => x.id === what.agentId);
      if (!a) throw new Error("agente não encontrado");
      agents = [a];
      name = a.name;
    } else if (what?.kind === "project") {
      const p = projectOrThrow(what.projectId);
      agents = allAgents.filter((a) => a.projectId === p.id);
      for (const r of getRecent().list().filter((x) => x.projectId === p.id)) {
        try {
          const graph = parseGraph(JSON.parse(await readFile(r.path, "utf8")));
          pipelines.push({ name: r.name, graph });
        } catch {
          /* arquivo sumiu ou inválido: fica de fora */
        }
      }
      if (!pipelines.length && !agents.length) throw new Error("este projeto ainda não tem pipelines nem agentes para exportar");
      name = p.name;
    } else throw new Error("o que exportar?");
    const pkg = buildPackage({ name, pipelines, agents, allAgents, tools: getMcp().list(), lessonsOf: (key) => db.listLessons<Lesson>(key) });
    const res = await dialog.showSaveDialog(win, {
      title: "Exportar pacote do Malha",
      defaultPath: join(await pipelinesDir(), packageFileName(name, ".malha")),
      filters: [{ name: "Pacote do Malha", extensions: ["malha"] }],
    });
    if (res.canceled || !res.filePath) return null;
    await writeFile(res.filePath, JSON.stringify(pkg, null, 2), "utf8");
    return res.filePath;
  });

  ipcMain.handle(IPC.packageOpen, async (event, text?: unknown): Promise<{ text: string; pkg: MalhaPackage; plan: ImportPlan } | null> => {
    const win = trusted(event);
    let content: string;
    if (typeof text === "string") content = text;
    else {
      const res = await dialog.showOpenDialog(win, { title: "Importar pacote do Malha", properties: ["openFile"], filters: [{ name: "Pacote do Malha", extensions: ["malha", "json"] }] });
      const file = res.filePaths[0];
      if (res.canceled || !file) return null;
      if ((await stat(file)).size > 10_000_000) throw new Error("o arquivo é grande demais para um pacote");
      content = await readFile(file, "utf8");
    }
    const pkg = parsePackage(content);
    return { text: content, pkg, plan: planImport(pkg, { agents: getStore().listAgents<AgentProfile>(), tools: getMcp().list() }) };
  });

  ipcMain.handle(IPC.packageImport, async (event, args: { text?: unknown; folder?: unknown; projectId?: unknown }): Promise<PackageImportResult> => {
    trusted(event);
    if (typeof args?.text !== "string") throw new Error("pacote inválido");
    const pkg = parsePackage(args.text);
    const folder = typeof args.folder === "string" && args.folder.trim() ? args.folder.trim() : app.getPath("documents");
    await assertDirectory(folder);
    const projectId = typeof args.projectId === "string" && getStore().getProject(args.projectId) ? args.projectId : undefined;
    const db = getStore();
    const plan = planImport(pkg, { agents: db.listAgents<AgentProfile>(), tools: getMcp().list() });
    const now = () => new Date().toISOString();
    const addLessons = (key: string, agentName: string, list: Array<{ text: string; enabled: boolean }>): number => {
      const have = new Set(db.listLessons<Lesson>(key).map((l) => l.text));
      let n = 0;
      for (const l of list) {
        if (have.has(l.text)) continue;
        db.saveLesson({ id: randomUUID(), key, agent: agentName, text: l.text, enabled: l.enabled, source: "manual", createdAt: now() } satisfies Lesson);
        n++;
      }
      return n;
    };

    // Ferramentas: reaproveita as iguais; as novas chegam sem os valores secretos
    const toolIds = new Map<string, string>();
    const toolsPending: string[] = [];
    let toolsCreated = 0;
    for (const t of pkg.tools) {
      const reuse = plan.tools.find((x) => x.ref === t.ref)?.reuse;
      if (reuse) toolIds.set(t.ref, reuse);
      else {
        const saved = getMcp().saveImported(t);
        toolIds.set(t.ref, saved.id);
        toolsCreated++;
        if (saved.missingKeys?.length) toolsPending.push(saved.name);
      }
    }
    // Agentes: reaproveita os de mesmo nome (e soma as lições que faltam); os novos trabalham na pasta escolhida
    const agentIds = new Map<string, string>();
    let agentsCreated = 0;
    let agentsReused = 0;
    let lessons = 0;
    for (const a of pkg.agents) {
      const reuse = plan.agents.find((x) => x.ref === a.ref)?.reuse;
      let id = reuse;
      if (!id) {
        id = randomUUID();
        const profile: AgentProfile = {
          id,
          name: a.name,
          purpose: a.purpose,
          provider: a.provider,
          model: a.model,
          ...(a.effort ? { effort: a.effort } : {}),
          mode: a.mode,
          color: a.color,
          icon: a.icon,
          cwd: folder,
          isolate: a.isolate,
          createdAt: now(),
          ...(a.sonar ? { sonar: a.sonar } : {}),
          ...(a.web && a.provider === "claude" ? { web: true } : {}),
          ...(a.tools.length ? { mcp: a.tools.map((r) => toolIds.get(r)!).filter(Boolean) } : {}),
          ...(projectId ? { projectId } : {}),
        };
        db.saveAgent(profile);
        agentsCreated++;
      } else agentsReused++;
      agentIds.set(a.ref, id);
      lessons += addLessons(id, a.name, a.lessons);
    }
    // Pipelines: viram arquivos em Documentos\Malha e entram em "Meus pipelines"
    const dir = await pipelinesDir();
    const pipelines: PackageImportResult["pipelines"] = [];
    for (const p of pkg.pipelines) {
      const graph = parseGraph(localGraph(p, (r) => agentIds.get(r) ?? r, (r) => toolIds.get(r) ?? r));
      let file = join(dir, packageFileName(p.name, ".json"));
      for (let i = 2; existsSync(file); i++) file = join(dir, packageFileName(`${p.name} ${i}`, ".json"));
      await writeFile(file, JSON.stringify(graph, null, 2), "utf8");
      approvedPaths.add(resolve(file));
      getRecent().add(file, p.name);
      if (projectId) getRecent().assign(file, projectId);
      for (const [nodeId, list] of Object.entries(p.stepLessons)) {
        const node = graph.nodes.find((n) => n.id === nodeId);
        if (node?.type === "agent" && !node.agentId) lessons += addLessons(`etapa:${graph.id}/${nodeId}`, node.label?.trim() || node.role, list);
      }
      pipelines.push({ name: p.name, path: file });
    }
    return { pipelines, agentsCreated, agentsReused, toolsCreated, toolsPending, lessons };
  });

  ipcMain.handle(IPC.fileOpenRecent, async (event, path: unknown): Promise<OpenedFile> => {
    trusted(event);
    // Só caminhos que o usuário já escolheu num diálogo (e que por isso estão na lista).
    if (typeof path !== "string" || !getRecent().has(path)) throw new Error("este arquivo não está em Meus pipelines");
    if ((await stat(path)).size > MAX_GRAPH_BYTES) throw new Error("arquivo grande demais para ser um pipeline");
    approvedPaths.add(resolve(path));
    const text = await readFile(path, "utf8");
    getRecent().add(path, pipelineName(text, basename(path))); // o nome pode ter mudado fora do app
    return { path, text };
  });

  ipcMain.handle(IPC.fileForget, (event, path: unknown): RecentPipeline[] => {
    trusted(event);
    if (typeof path === "string") getRecent().remove(path);
    return getRecent().list();
  });

  ipcMain.handle(IPC.filesPick, async (event): Promise<FileRef[]> => {
    const win = trusted(event);
    const res = await dialog.showOpenDialog(win, { title: "Anexar arquivos ou imagens", properties: ["openFile", "multiSelections"] });
    if (res.canceled) return [];
    return Promise.all(res.filePaths.slice(0, MAX_ATTACHMENTS).map((p) => attachFromPath(attachmentsRoot(), p)));
  });

  ipcMain.handle(IPC.filesFromData, async (event, name: unknown, bytes: unknown): Promise<FileRef> => {
    trusted(event);
    if (typeof name !== "string" || !(bytes instanceof Uint8Array)) throw new Error("anexo inválido");
    return attachFromData(attachmentsRoot(), name, bytes);
  });

  ipcMain.handle(IPC.filesFromPaths, async (event, paths: unknown): Promise<FileRef[]> => {
    trusted(event);
    if (!Array.isArray(paths) || paths.some((p) => typeof p !== "string")) throw new Error("anexos inválidos");
    return Promise.all((paths as string[]).slice(0, MAX_ATTACHMENTS).map((p) => attachFromPath(attachmentsRoot(), p)));
  });

  ipcMain.handle(IPC.filesPreview, async (event, path: unknown): Promise<string | null> => {
    trusted(event);
    return typeof path === "string" ? imagePreview(path) : null;
  });

  ipcMain.handle(IPC.filesOpen, async (event, path: unknown): Promise<void> => {
    trusted(event);
    if (typeof path !== "string") return;
    if (!(await stat(path).catch(() => null))?.isFile()) throw new Error("o arquivo não existe mais");
    if (!opensSafely(path)) return shell.showItemInFolder(path);
    const err = await shell.openPath(path);
    if (err) throw new Error(err);
  });

  ipcMain.handle(IPC.filesReveal, async (event, path: unknown): Promise<void> => {
    trusted(event);
    if (typeof path === "string") shell.showItemInFolder(path);
  });

  ipcMain.handle(IPC.pickDirectory, async (event): Promise<string | null> => {
    const win = trusted(event);
    const res = await dialog.showOpenDialog(win, { title: "Pasta de trabalho dos agentes", properties: ["openDirectory"] });
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });

}
