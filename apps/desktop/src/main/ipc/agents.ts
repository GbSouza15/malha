import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { ipcMain } from "electron";
import { agentGraphId, type AgentProfile } from "@malha/conversation";
import { cleanLessonInput, lessonKey, type Lesson } from "../../shared/lessons";
import { isEffort } from "../../shared/effort";
import { parseGraph } from "@malha/graph-schema";
import { IPC, type AgentInput, type Project } from "../../shared/api";
import { readImproved, type ImproveAgentInput, type ImprovedAgent } from "../../shared/instructions";
import { WRITER_NODE, writerGraph, writerTask } from "../agentWriter";
import { activeOfConversation, actives, assertDirectory, audit, getMcp, getSkills, getStore, repoOfRun, trusted } from "./context";
import { makeRunner } from "./runners";
import { malhaDir } from "./files";

// Agentes salvos e as lições de cada um.

// ── Lições por agente ──
const saveLesson = (raw: unknown): Lesson => {
  const input = cleanLessonInput(raw);
  const db = getStore();
  const prev = input.id ? db.getLesson<Lesson>(input.id) : undefined;
  const lesson: Lesson = {
    id: prev?.id ?? randomUUID(),
    key: input.key,
    agent: input.agent,
    text: input.text,
    enabled: input.enabled !== false,
    source: prev?.source ?? input.source ?? "manual",
    ...((prev?.runId ?? input.runId) ? { runId: prev?.runId ?? input.runId } : {}),
    createdAt: prev?.createdAt ?? new Date().toISOString(),
  };
  db.saveLesson(lesson);
  if (!prev) {
    const agent = lesson.key.startsWith("etapa:") ? undefined : db.getAgent<AgentProfile>(lesson.key);
    const project = agent?.projectId ? db.getProject<Project>(agent.projectId) : undefined;
    const repo = (lesson.runId ? repoOfRun(lesson.runId) : undefined) ?? project?.repo;
    audit({ kind: "lesson", ...(repo ? { repo } : {}), agent: lesson.agent, text: lesson.text, source: lesson.source, ...(lesson.runId ? { runId: lesson.runId } : {}) });
  }
  return lesson;
};

export function registerAgents(): void {
  ipcMain.handle(IPC.lessonsList, (event, key?: unknown): Lesson[] => (trusted(event), getStore().listLessons<Lesson>(typeof key === "string" && key ? key : undefined)));

  ipcMain.handle(IPC.lessonsSave, (event, input: unknown): Lesson => (trusted(event), saveLesson(input)));

  ipcMain.handle(IPC.lessonsRemove, (event, id: unknown) => {
    trusted(event);
    if (typeof id === "string") getStore().deleteLesson(id);
  });

  ipcMain.handle(IPC.lessonsFromRun, (event, args: { runId?: unknown; nodeId?: unknown; text?: unknown }): Lesson => {
    trusted(event);
    const run = typeof args?.runId === "string" ? actives.get(args.runId) : undefined;
    const node = run?.graph.nodes.find((n) => n.id === args?.nodeId);
    if (!run || !node || node.type !== "agent") throw new Error("essa etapa não está mais rodando: guarde a lição pela área Agentes");
    return saveLesson({ key: lessonKey(run.graph.id, node), agent: node.label?.trim() || node.role || node.id, text: args.text, source: "approval", runId: run.runId });
  });

  // ── Agentes ──

  ipcMain.handle(IPC.agentsList, (event): AgentProfile[] => (trusted(event), getStore().listAgents<AgentProfile>()));

  ipcMain.handle(IPC.agentsSave, async (event, input: AgentInput): Promise<AgentProfile> => {
    trusted(event);
    const db = getStore();
    const id = typeof input?.id === "string" && input.id ? input.id : randomUUID();
    const previous = db.getAgent<AgentProfile>(id);
    const name = typeof input?.name === "string" ? input.name.trim().slice(0, 60) : "";
    if (!name) throw new Error("dê um nome ao agente");
    const provider = input.provider === "codex" ? "codex" : "claude";
    let cwd = typeof input.cwd === "string" ? input.cwd.trim() : "";
    if (cwd) await assertDirectory(cwd);
    else {
      // Sem pasta escolhida: uma pasta própria do agente, para ele não mexer em nada que você não indicou.
      const slug = name.normalize("NFD").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "agente";
      cwd = previous?.cwd ?? join(await malhaDir(), "agentes", `${slug}-${id.slice(0, 6)}`);
      await mkdir(cwd, { recursive: true });
    }
    const profile: AgentProfile = {
      id,
      name,
      purpose: typeof input.purpose === "string" ? input.purpose.slice(0, 8000) : "",
      provider,
      model: typeof input.model === "string" && input.model.trim() ? input.model.trim().slice(0, 100) : null,
      ...(isEffort(input.effort) && !(provider === "codex" && input.effort === "max") ? { effort: input.effort } : {}),
      // O Codex não tem como perguntar no meio do trabalho.
      mode: input.mode === "auto" ? "auto" : input.mode === "ask" && provider === "claude" ? "ask" : "readonly",
      color: typeof input.color === "string" && /^#[0-9a-f]{6}$/i.test(input.color) ? input.color : "#0f9b8e",
      icon: typeof input.icon === "string" ? input.icon.slice(0, 30) : "bot",
      cwd,
      isolate: input.isolate === true,
      ...(input.sonar === "issues" || input.sonar === "analyze" ? { sonar: input.sonar } : {}),
      ...(input.web === true && provider === "claude" ? { web: true } : {}),
      ...(Array.isArray(input.mcp) && input.mcp.length ? { mcp: [...new Set(input.mcp.filter((x): x is string => typeof x === "string" && getMcp().list().some((s) => s.id === x)))] } : {}),
      ...(typeof input.projectId === "string" && getStore().getProject(input.projectId) ? { projectId: input.projectId } : {}),
      createdAt: previous?.createdAt ?? new Date().toISOString(),
    };
    db.saveAgent(profile);
    return profile;
  });

  /** Um "Melhorar com IA" por vez: o mesmo clique duas vezes não gasta em dobro. */
  let improving: AbortController | null = null;
  ipcMain.handle(IPC.agentsImprove, async (event, raw: unknown): Promise<ImprovedAgent> => {
    trusted(event);
    const input = cleanImprove(raw);
    const project = input.projectId ? getStore().getProject<Project>(input.projectId) : undefined;
    // A pasta que ele lê: a do projeto do agente ou a escolhida no formulário. Sem pasta, escreve instruções gerais.
    const cwd = project?.repo || input.cwd || (await malhaDir());
    await assertDirectory(cwd);
    improving?.abort();
    const ctrl = new AbortController();
    improving = ctrl;
    const timer = setTimeout(() => ctrl.abort(), 180_000);
    try {
      const graph = parseGraph(writerGraph(input.provider));
      const node = graph.nodes.find((n) => n.id === WRITER_NODE);
      if (!node || node.type !== "agent") throw new Error("redator ausente");
      const runner = makeRunner(graph, input.model ?? undefined);
      const result = await runner.run({ node, prompt: writerTask(input, project), cwd, signal: ctrl.signal });
      return readImproved(result.output);
    } catch (err) {
      if (ctrl.signal.aborted) throw new Error("a IA demorou demais ou o pedido foi trocado por outro: tente de novo");
      throw err;
    } finally {
      clearTimeout(timer);
      if (improving === ctrl) improving = null;
    }
  });

  ipcMain.handle(IPC.agentsRemove, (event, id: unknown) => {
    trusted(event);
    if (typeof id !== "string") throw new Error("agente inválido");
    const db = getStore();
    const graphId = agentGraphId(id);
    const open = db.listConversations(graphId).filter((c) => c.workspace && c.state === "active");
    if (db.listConversations(graphId).some((c) => activeOfConversation(c.id))) throw new Error("espere o pedido em andamento terminar");
    if (open.length) throw new Error(`este agente tem ${open.length} conversa(s) isolada(s) sem integrar: integre ou descarte antes, para não perder o trabalho`);
    db.deleteAgent(id, graphId);
    db.deleteLessonsOf(id);
    getSkills().forgetAgent(id);
  });

}

/** O pedido do "Melhorar com IA" validado (o que vem da tela não é confiável). */
function cleanImprove(raw: unknown): ImproveAgentInput {
  const r = (raw ?? {}) as Partial<Record<keyof ImproveAgentInput, unknown>>;
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
  const purpose = str(r.purpose, 8000);
  const name = str(r.name, 60);
  if (!purpose.trim() && !name.trim()) throw new Error("escreva o nome ou em que o agente deve ajudar antes de melhorar");
  const provider = r.provider === "codex" ? "codex" : "claude";
  const mode = r.mode === "auto" || r.mode === "readonly" ? r.mode : "ask";
  const model = str(r.model, 100).trim();
  const cwd = str(r.cwd, 1000).trim();
  return {
    name,
    purpose,
    mode,
    provider,
    ...(model ? { model } : {}),
    ...(typeof r.projectId === "string" && r.projectId ? { projectId: r.projectId } : {}),
    ...(cwd ? { cwd } : {}),
    ...(str(r.adjust, 1000).trim() ? { adjust: str(r.adjust, 1000) } : {}),
    ...(str(r.previous, 8000).trim() ? { previous: str(r.previous, 8000) } : {}),
  };
}
