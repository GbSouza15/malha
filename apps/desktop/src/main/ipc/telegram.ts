import { app, ipcMain } from "electron";
import { IPC, squadGraphId, type Project, type TelegramStatus } from "../../shared/api";
import { TelegramBridge } from "../telegram";
import { actives, getStore, mainWindowOf, secretCodec, trusted } from "./context";
import { askHooks, respondPermission } from "./runs";

// Telegram: o bot da pessoa fala com o time do projeto. O main lê as mensagens; a tela manda o pedido à Conversa pelo
// mesmo caminho de quando você digita (ela monta o time); a resposta e as permissões voltam ao Telegram por aqui.

let bridge: TelegramBridge | null = null;

const toWindow = (channel: string, payload: unknown) => {
  const win = mainWindowOf();
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
};

export const getTelegram = (): TelegramBridge =>
  (bridge ??= new TelegramBridge({
    dir: app.getPath("userData"),
    codec: secretCodec(),
    deps: {
      projects: () => getStore().listProjects<Project>().map((p) => ({ id: p.id, name: p.name })),
      running: () => [...actives.values()].map((r) => ({ name: r.name, startedAt: r.startedAt })),
      stopProject: (projectId) => {
        const runs = [...actives.values()].filter((r) => r.graph.id === squadGraphId(projectId));
        for (const r of runs) r.abort.abort();
        return runs.length;
      },
      answer: (runId, requestId, allow, always) => respondPermission(runId, requestId, { allow, always }),
    },
    onIncoming: (m) => toWindow(IPC.telegramIncoming, m),
    onStatus: (s) => toWindow(IPC.telegramStatusEvent, s),
  }));

export function startTelegram(): void {
  askHooks.permission = (prompt, who) => {
    const t = getTelegram();
    if (t.isTracked(prompt.runId)) void t.ask({ runId: prompt.runId, requestId: prompt.requestId, tool: prompt.tool, detail: prompt.detail, ...(who ? { who } : {}) });
  };
  askHooks.resolved = (r) => {
    if (r.kind === "permission") bridge?.resolved(r.id);
  };
  getTelegram().start();
}

export function stopTelegram(): void {
  bridge?.stop();
}

export function registerTelegram(): void {
  ipcMain.handle(IPC.telegramStatus, (event): TelegramStatus => {
    trusted(event);
    return getTelegram().status();
  });
  ipcMain.handle(IPC.telegramSetToken, async (event, token: unknown): Promise<TelegramStatus> => {
    trusted(event);
    return getTelegram().setToken(typeof token === "string" ? token : "");
  });
  ipcMain.handle(IPC.telegramPair, (event): TelegramStatus => {
    trusted(event);
    return getTelegram().pair();
  });
  ipcMain.handle(IPC.telegramUnpair, (event): TelegramStatus => {
    trusted(event);
    return getTelegram().unpair();
  });
  ipcMain.handle(IPC.telegramRemove, (event): TelegramStatus => {
    trusted(event);
    return getTelegram().remove();
  });
  ipcMain.handle(IPC.telegramSetEnabled, (event, on: unknown): TelegramStatus => {
    trusted(event);
    return getTelegram().setEnabled(on === true);
  });
  ipcMain.handle(IPC.telegramSetProject, (event, projectId: unknown): TelegramStatus => {
    trusted(event);
    if (typeof projectId !== "string") throw new Error("projeto inválido");
    return getTelegram().setProject(projectId);
  });
  ipcMain.handle(IPC.telegramNotify, async (event, text: unknown): Promise<void> => {
    trusted(event);
    if (typeof text !== "string") throw new Error("texto inválido");
    await getTelegram().notify(text.slice(0, 4000));
  });
}
