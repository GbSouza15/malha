import { create } from "zustand";
import type { McpServerInput, McpServerPublic, McpToolInfo } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { t } from "../lib/i18n";
import { useUi } from "./ui";

// O cadastro de ferramentas externas (servidores MCP).

interface McpState {
  list: McpServerPublic[];
  loaded: boolean;
  error: string | null;
  load(): Promise<void>;
  save(input: McpServerInput): Promise<McpServerPublic | null>;
  remove(id: string): Promise<void>;
  test(id: string): Promise<{ ok: true; tools: McpToolInfo[] } | { ok: false; error: string }>;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(err));

export const useMcp = create<McpState>((set, get) => ({
  list: [],
  loaded: false,
  error: null,
  async load() {
    try {
      set({ list: await bridge.mcp.list(), loaded: true });
    } catch (err) {
      set({ loaded: true, error: errorText(err) });
    }
  },
  async save(input) {
    set({ error: null });
    try {
      const s = await bridge.mcp.save(input);
      set({ list: [...get().list.filter((x) => x.id !== s.id), s].sort((a, b) => a.createdAt.localeCompare(b.createdAt)) });
      useUi.getState().notify({ kind: "info", text: t("Ferramenta “{name}” salva. Ligue ela nos agentes que vão usar.", { name: s.name }) });
      return s;
    } catch (err) {
      set({ error: errorText(err) });
      return null;
    }
  },
  async remove(id) {
    try {
      await bridge.mcp.remove(id);
      set({ list: get().list.filter((x) => x.id !== id) });
    } catch (err) {
      set({ error: errorText(err) });
    }
  },
  async test(id) {
    try {
      return { ok: true, tools: await bridge.mcp.test(id) };
    } catch (err) {
      return { ok: false, error: errorText(err) };
    }
  },
}));
