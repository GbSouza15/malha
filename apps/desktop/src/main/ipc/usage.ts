import { ipcMain } from "electron";
import { agentGraphId, type AgentProfile } from "@malha/conversation";
import { plansNotAllowed, readLogs, readPlans } from "../usage";
import { IPC, type UsageActivity, type UsagePlans } from "../../shared/api";
import { getStore, trusted } from "./context";
import { subscriptionsAllowed } from "./runners";

// Uso: limites das assinaturas e consumo.

export function registerUsage(): void {
  ipcMain.handle(IPC.usagePlans, (event, refresh?: unknown): Promise<UsagePlans> | UsagePlans => {
    trusted(event);
    return subscriptionsAllowed() ? readPlans(refresh === true) : plansNotAllowed();
  });

  ipcMain.handle(IPC.usageActivity, async (event): Promise<UsageActivity> => {
    trusted(event);
    const db = getStore();
    const iso = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const week = new Map(db.conversationUsage(iso(7)).map((u) => [u.graphId, u]));
    const names = new Map(db.listAgents<AgentProfile>().map((a) => [agentGraphId(a.id), a.name]));
    const conversations = db.conversationUsage(iso(30)).map((u) => ({
      graphId: u.graphId,
      name: names.get(u.graphId) ?? u.graphId,
      requests7: week.get(u.graphId)?.requests ?? 0,
      requests30: u.requests,
      cost7: week.get(u.graphId)?.costUsd ?? 0,
      cost30: u.costUsd,
    }));
    return { ...(await readLogs()), conversations, readAt: new Date().toISOString() };
  });

}
