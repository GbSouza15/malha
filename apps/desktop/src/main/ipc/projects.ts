import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { ipcMain } from "electron";
import type { AgentProfile } from "@malha/conversation";
import { parseGraph } from "@malha/graph-schema";
import { commitsSinceMemory, headOf, MAPPER_NODE, mapperGraph, mapperTask } from "../projects";
import { checkConnectors, checkReceiptKinds, checkTeam, IPC, PROJECT_INSTRUCTIONS_MAX, type Project, type ProjectCheck, type ProjectInput, type ProjectInstructions } from "../../shared/api";
import { assertCapacity, assertDirectory, audit, getActions, getStore, trusted } from "./context";
import { makeRunner } from "./runners";
import { getRecent } from "./files";
import { listProjectFiles, matchFiles } from "../project-files";
import { projectChecks } from "../receipt";
import { launch } from "./runs";

// Projetos e a memória de cada um.

// ── Projetos ──
export const projectOrThrow = (id: unknown): Project => {
  const p = typeof id === "string" ? getStore().getProject<Project>(id) : undefined;
  if (!p) throw new Error("projeto não encontrado");
  return p;
};

/** O CLAUDE.md da pasta do projeto: o mesmo arquivo que os runners leem e põem no pedido de cada agente. */
const instructionsPath = (p: Project) => join(p.repo, "CLAUDE.md");

async function readInstructions(p: Project): Promise<ProjectInstructions> {
  const path = instructionsPath(p);
  try {
    return { path, text: await readFile(path, "utf8"), exists: true };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { path, text: "", exists: false };
    throw err;
  }
}

export function registerProjects(): void {
  ipcMain.handle(IPC.projectsList, (event): Project[] => (trusted(event), getStore().listProjects<Project>()));

  ipcMain.handle(IPC.projectsSave, async (event, input: ProjectInput): Promise<Project> => {
    trusted(event);
    const name = typeof input?.name === "string" ? input.name.trim().slice(0, 80) : "";
    if (!name) throw new Error("dê um nome ao projeto");
    if (typeof input.repo !== "string" || !input.repo.trim()) throw new Error("escolha a pasta da aplicação");
    const repo = resolve(input.repo.trim());
    await assertDirectory(repo);
    const id = typeof input.id === "string" && input.id ? input.id : randomUUID();
    const prev = getStore().getProject<Project>(id);
    // Trocou a pasta: os agentes do projeto que estavam na pasta antiga vão junto.
    if (prev && prev.repo !== repo) {
      for (const a of getStore().listAgents<AgentProfile>()) {
        if (a.projectId === id && resolve(a.cwd) === resolve(prev.repo)) getStore().saveAgent({ ...a, cwd: repo });
      }
    }
    const project: Project = {
      ...(prev ?? {}),
      id,
      name,
      repo,
      icon: typeof input.icon === "string" && input.icon ? input.icon.slice(0, 30) : (prev?.icon ?? "terra"),
      createdAt: prev?.createdAt ?? new Date().toISOString(),
    };
    getStore().saveProject(project);
    return project;
  });

  ipcMain.handle(IPC.projectsRemove, (event, id: unknown) => {
    trusted(event);
    const p = projectOrThrow(id);
    // Os agentes do projeto continuam, como gerais; os pipelines também (só perdem a marca)
    for (const a of getStore().listAgents<AgentProfile>()) if (a.projectId === p.id) getStore().saveAgent({ ...a, projectId: undefined });
    for (const r of getRecent().list()) if (r.projectId === p.id) getRecent().assign(r.path, null);
    getStore().deleteProject(p.id);
  });

  ipcMain.handle(IPC.projectsSetMemory, (event, id: unknown, memory: unknown): Project => {
    trusted(event);
    if (typeof memory !== "string") throw new Error("memória inválida");
    const p = projectOrThrow(id);
    const next: Project = { ...p, memory: memory.slice(0, 60_000), memoryAt: new Date().toISOString() };
    getStore().saveProject(next);
    audit({ kind: "memory", repo: p.repo, project: p.name, how: "edited" });
    return next;
  });

  ipcMain.handle(IPC.projectsInstructions, async (event, id: unknown): Promise<ProjectInstructions> => {
    trusted(event);
    return readInstructions(projectOrThrow(id));
  });

  ipcMain.handle(IPC.projectsSetInstructions, async (event, id: unknown, text: unknown): Promise<ProjectInstructions> => {
    trusted(event);
    if (typeof text !== "string") throw new Error("instruções inválidas");
    if (text.length > PROJECT_INSTRUCTIONS_MAX) throw new Error(`as instruções passam de ${PROJECT_INSTRUCTIONS_MAX.toLocaleString("pt-BR")} caracteres`);
    const p = projectOrThrow(id);
    await assertDirectory(p.repo);
    // Grava num temporário e troca: um arquivo pela metade nunca chega a um agente.
    const path = instructionsPath(p);
    const tmp = `${path}.${randomUUID().slice(0, 8)}.tmp`;
    await writeFile(tmp, text, { encoding: "utf8", flag: "wx" });
    await rename(tmp, path);
    audit({ kind: "memory", repo: p.repo, project: p.name, how: "edited" });
    return { path, text, exists: true };
  });

  ipcMain.handle(IPC.projectsSetTeam, (event, id: unknown, team: unknown): Project => {
    trusted(event);
    const p = projectOrThrow(id);
    const { team: _old, ...rest } = p;
    const next: Project = team === null ? rest : { ...rest, team: checkTeam(team) };
    getStore().saveProject(next);
    return next;
  });

  ipcMain.handle(IPC.projectsChecks, (event, id: unknown): ProjectCheck[] => {
    trusted(event);
    return projectChecks(projectOrThrow(id).repo);
  });

  ipcMain.handle(IPC.projectsSetChecks, (event, id: unknown, kinds: unknown): Project => {
    trusted(event);
    const p = projectOrThrow(id);
    const { checks: _old, ...rest } = p;
    const list = checkReceiptKinds(kinds);
    const next: Project = list.length ? { ...rest, checks: list } : rest;
    getStore().saveProject(next);
    audit({ kind: "project.checks", repo: p.repo, name: p.name, checks: list });
    return next;
  });

  ipcMain.handle(IPC.projectsSetActions, (event, id: unknown, ids: unknown): Project => {
    trusted(event);
    const p = projectOrThrow(id);
    const installed = new Set(getActions().list().map((a) => a.manifest.id));
    const list = [...new Set(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string" && installed.has(x)) : [])];
    const { actions: _old, ...rest } = p;
    const next: Project = list.length ? { ...rest, actions: list } : rest;
    getStore().saveProject(next);
    return next;
  });

  ipcMain.handle(IPC.projectsSetConnectors, (event, id: unknown, ids: unknown): Project => {
    trusted(event);
    const p = projectOrThrow(id);
    const list = checkConnectors(ids);
    const { connectors: _old, ...rest } = p;
    const next: Project = list.length ? { ...rest, connectors: list } : rest;
    getStore().saveProject(next);
    audit({ kind: "project.connectors", repo: p.repo, name: p.name, connectors: list });
    return next;
  });

  ipcMain.handle(IPC.projectsFiles, async (event, id: unknown, query: unknown): Promise<string[]> => {
    trusted(event);
    const p = projectOrThrow(id);
    return matchFiles(await listProjectFiles(p.repo), typeof query === "string" ? query.slice(0, 200) : "");
  });

  ipcMain.handle(IPC.projectsStatus, async (event, id: unknown) => {
    trusted(event);
    const p = projectOrThrow(id);
    const head = await headOf(p.repo);
    return { git: !!head, commitsSince: head ? await commitsSinceMemory(p) : null };
  });

  ipcMain.handle(IPC.projectsMap, async (event, id: unknown): Promise<{ runId: string }> => {
    const win = trusted(event);
    assertCapacity();
    const p = projectOrThrow(id);
    await assertDirectory(p.repo);
    const graph = parseGraph(mapperGraph());
    const runner = makeRunner(graph, undefined);
    const task = await mapperTask(p);
    const runId = randomUUID();
    launch(win, {
      runner,
      graph,
      task,
      cwd: p.repo,
      runId,
      onDone: (result) => {
        const out = result?.outputs[MAPPER_NODE] as { text?: unknown } | undefined;
        const text = typeof out?.text === "string" ? out.text.trim() : "";
        if (result?.status !== "completed" || !text) return;
        void headOf(p.repo).then((head) => {
          const now = getStore().getProject<Project>(p.id);
          if (now) {
            getStore().saveProject({ ...now, memory: text, memoryAt: new Date().toISOString(), ...(head ? { memoryHead: head } : {}) });
            audit({ kind: "memory", repo: now.repo, project: now.name, how: "mapped" });
          }
        });
      },
    });
    return { runId };
  });

}
