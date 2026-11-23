import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// O Electron de mentira: os canais registrados ficam num mapa, a pasta do app é temporária.
const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
const userData = mkdtempSync(join(tmpdir(), "malha-ipc-"));
vi.mock("electron", () => ({
  app: { getPath: () => userData, isPackaged: false },
  ipcMain: { handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => handlers.set(channel, fn) },
  BrowserWindow: class {},
  dialog: {},
  shell: {},
  screen: {},
  Notification: class {
    static isSupported() {
      return false;
    }
  },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
}));

const { IPC } = await import("../../shared/api");
const { registerIpc, closeStore } = await import("./index");
const { actives, getStore, MAX_PARALLEL_RUNS } = await import("./context");
type ActiveRun = import("./context").ActiveRun;
const { assertMergeIdle } = await import("./merge");

const sender = { send: vi.fn() };
const win = { webContents: sender, isDestroyed: () => false, isFocused: () => true, flashFrame: () => undefined };
const event = { sender };
const call = (channel: string, ...args: unknown[]) => {
  const fn = handlers.get(channel);
  if (!fn) throw new Error(`canal não registrado: ${channel}`);
  return fn(event, ...args);
};
const work = mkdtempSync(join(tmpdir(), "malha-pasta-"));
const graph = { version: 1, id: "p", name: "P", entry: "a", nodes: [{ id: "a", type: "agent", label: "A", role: "dev", systemPrompt: "" }], edges: [] };
const fakeRun = (over: Partial<ActiveRun>): ActiveRun => ({
  runId: Math.random().toString(36).slice(2),
  abort: new AbortController(),
  gates: new Map(),
  permissions: new Map(),
  alwaysAllowed: new Set(),
  name: "Outra execução",
  graph: graph as never,
  task: "x",
  cwd: join(tmpdir(), "outra-pasta"),
  startedAt: new Date().toISOString(),
  ...over,
});

beforeAll(() => registerIpc(() => win as never));
beforeEach(() => actives.clear());
afterAll(() => {
  actives.clear();
  closeStore();
  rmSync(userData, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
});

describe("canais", () => {
  it("só aceitam pedidos da janela do Malha", async () => {
    await expect(Promise.resolve().then(() => handlers.get(IPC.runActive)!({ sender: {} }))).rejects.toThrow(/origem não confiável/);
    expect(await call(IPC.runActive)).toEqual([]);
  });

  it("recusam a quinta execução ao mesmo tempo", async () => {
    for (let i = 0; i < MAX_PARALLEL_RUNS; i++) actives.set(String(i), fakeRun({ runId: String(i), cwd: join(tmpdir(), `p${i}`) }));
    await expect(call(IPC.runStart, { graph, task: "faça", cwd: work })).rejects.toThrow(/já há 4 execuções/);
  });

  it("recusam duas execuções na mesma pasta", async () => {
    // Pela assinatura (sem API key): o pedido passa da escolha do runner e chega na checagem da pasta
    await call(IPC.settingsUpdate, { provider: "claude-code" });
    actives.set("x", fakeRun({ runId: "x", cwd: work }));
    await expect(call(IPC.runStart, { graph, task: "faça", cwd: work })).rejects.toThrow(/já está trabalhando nesta pasta/);
  });

  it("um segundo envio na mesma conversa é recusado sem gravar a mensagem", async () => {
    const conv = getStore().createConversation({ id: "c1", graphId: "p", title: "Nova conversa", cwd: work, workCwd: work, workspace: null });
    actives.set("r", fakeRun({ runId: "r", conversationId: conv.id }));
    await expect(call(IPC.chatSend, { conversationId: conv.id, graph, text: "de novo" })).rejects.toThrow(/espere o pedido em andamento terminar/);
    expect(getStore().listMessages(conv.id)).toHaveLength(0);
  });

  it("concluir ou abortar um merge espera o agente que mexe na cópia dele", () => {
    const s = { repo: join(tmpdir(), "repo"), path: join(userData, "worktrees", "merge-1") };
    expect(() => assertMergeIdle(s)).not.toThrow();
    actives.set("m", fakeRun({ runId: "m", name: "Resolver conflitos", cwd: s.path }));
    expect(() => assertMergeIdle(s)).toThrow(/"Resolver conflitos" está trabalhando neste merge/);
  });

  it("integrar a mesma execução duas vezes ao mesmo tempo: a segunda é recusada", async () => {
    // Sem worktree, a primeira falha logo; o que importa é que a segunda nem começa enquanto a primeira roda
    const first = call(IPC.workspaceIntegrate, "sem-worktree") as Promise<unknown>;
    const second = call(IPC.workspaceIntegrate, "sem-worktree") as Promise<unknown>;
    await expect(second).rejects.toThrow(/já está em andamento/);
    await expect(first).rejects.toThrow();
  });
});
