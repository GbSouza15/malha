import { ipcMain } from "electron";
import type { AgentProfile } from "@malha/conversation";
import { probeMcp } from "../mcp";
import type { McpServerInput, McpServerPublic, McpToolInfo } from "../../shared/mcp";
import { IPC } from "../../shared/api";
import { getMcp, getSkills, getStore, trusted } from "./context";

// Ferramentas externas (servidores MCP).

export function registerTools(): void {
  ipcMain.handle(IPC.mcpList, (event): McpServerPublic[] => (trusted(event), getMcp().list()));

  ipcMain.handle(IPC.mcpSave, (event, input: McpServerInput): McpServerPublic => (trusted(event), getMcp().save(input)));

  ipcMain.handle(IPC.mcpRemove, (event, id: unknown) => {
    trusted(event);
    if (typeof id !== "string") return;
    getMcp().remove(id);
    // Os agentes que usavam a ferramenta deixam de usar
    for (const a of getStore().listAgents<AgentProfile>()) if (a.mcp?.includes(id)) getStore().saveAgent({ ...a, mcp: a.mcp.filter((x) => x !== id) });
  });

  ipcMain.handle(IPC.mcpTest, async (event, id: unknown): Promise<McpToolInfo[]> => {
    trusted(event);
    if (typeof id !== "string") throw new Error("ferramenta inválida");
    const [server] = getMcp().resolve([id]);
    return probeMcp(server!);
  });

  // Skills do skills.sh
  ipcMain.handle(IPC.skillsList, (event) => (trusted(event), getSkills().list()));
  ipcMain.handle(IPC.skillsSearch, (event, q: unknown) => (trusted(event), getSkills().search(q)));
  ipcMain.handle(IPC.skillsPreview, (event, source: unknown, slug: unknown) => (trusted(event), getSkills().preview(source, slug)));
  ipcMain.handle(IPC.skillsInstall, (event, source: unknown, slug: unknown, hash: unknown, usedBy: unknown) => (trusted(event), getSkills().install(source, slug, hash, usedBy)));
  ipcMain.handle(IPC.skillsRemove, (event, id: unknown) => (trusted(event), getSkills().remove(id)));
  ipcMain.handle(IPC.skillsUsedBy, (event, id: unknown, usedBy: unknown) => (trusted(event), getSkills().setUsedBy(id, usedBy)));

}
