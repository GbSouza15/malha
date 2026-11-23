import { writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { dialog, ipcMain } from "electron";
import type { AgentProfile } from "@malha/conversation";
import { projectOfPath } from "../projects";
import { buildTimeline, TIMELINE_EVENT_TYPES, type AuditEntry, type TimelineData } from "../../shared/timeline";
import { IPC } from "../../shared/api";
import { actives, getStore, trusted } from "./context";
import { projectOrThrow } from "./projects";

// Linha do tempo: o que os agentes e você fizeram.

export function registerTimeline(): void {
  ipcMain.handle(IPC.timelineExport, async (event, text: unknown, suggestedName: unknown): Promise<string | null> => {
    const win = trusted(event);
    if (typeof text !== "string" || text.length > 20_000_000) throw new Error("conteúdo inválido");
    const name = typeof suggestedName === "string" && suggestedName.trim() ? basename(suggestedName.trim()).replace(/[^\w.\- ]+/g, "-") : "linha-do-tempo.csv";
    const res = await dialog.showSaveDialog(win, { title: "Exportar a linha do tempo", defaultPath: name.endsWith(".csv") ? name : `${name}.csv`, filters: [{ name: "CSV", extensions: ["csv"] }] });
    if (res.canceled || !res.filePath) return null;
    // BOM: o Excel abre os acentos certos
    await writeFile(res.filePath, "\uFEFF" + text, "utf8");
    return res.filePath;
  });

  ipcMain.handle(IPC.timelineList, (event, args: { projectId?: unknown; days?: unknown }): TimelineData => {
    trusted(event);
    const db = getStore();
    const days = typeof args?.days === "number" && args.days > 0 ? args.days : 0;
    const since = days ? new Date(Date.now() - days * 86_400_000).toISOString() : "1970-01-01T00:00:00.000Z";
    const project = typeof args?.projectId === "string" && args.projectId ? projectOrThrow(args.projectId) : null;
    const inScope = (repo: string | undefined) => !project || (!!repo && projectOfPath([project], repo) !== undefined);
    // Conversas isoladas rodam num worktree: a pasta delas é a que você escolheu
    const norm = (p: string) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p));
    const convRepo = new Map(db.listConversations(undefined, 5000).map((c) => [norm(c.workCwd), c.cwd]));
    const runs = db.listRunsSince(since).map((row) => {
      const conversationRepo = convRepo.get(norm(row.cwd));
      return { ...row, events: db.getEventsOfTypes(row.id, [...TIMELINE_EVENT_TYPES]), live: actives.has(row.id), ...(conversationRepo ? { conversationRepo } : {}) };
    });
    const nameOf = (graphId: string) => (graphId.startsWith("agente-") ? db.getAgent<AgentProfile>(graphId.slice("agente-".length))?.name : undefined);
    return buildTimeline(since, runs, db.listAudit<AuditEntry>(since), inScope, nameOf);
  });
}
