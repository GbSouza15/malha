import { randomUUID } from "node:crypto";
import { ipcMain } from "electron";
import { IPC } from "../../shared/api";
import type { FuzzProgress, TrafficRequest, TrafficState } from "../../shared/traffic";
import { setBrowserTap } from "../browserView";
import { TrafficRecorder } from "../traffic";
import { audit, getSettings, mainWindowOf, trusted } from "./context";
import { projectOrThrow } from "./projects";

// A aba Tráfego: grava o que o Navegador da sessão pede ao app e manda pedidos mudados (só localhost).

let recorder: TrafficRecorder | null = null;
const send = (channel: string, payload: unknown) => {
  const win = mainWindowOf();
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
};

/** O pedido que veio da tela, conferido no formato (o conteúdo é conferido ao mandar). */
function requestOf(v: unknown): TrafficRequest {
  const r = (v ?? {}) as Partial<TrafficRequest>;
  if (typeof r.method !== "string" || typeof r.url !== "string" || typeof r.body !== "string" || !Array.isArray(r.headers)) throw new Error("pedido inválido");
  if (r.body.length > 1_000_000 || r.url.length > 8_000 || r.headers.length > 100) throw new Error("pedido grande demais");
  const headers = r.headers.map((h): [string, string] => {
    if (!Array.isArray(h) || typeof h[0] !== "string" || typeof h[1] !== "string") throw new Error("cabeçalho inválido");
    return [h[0].trim(), h[1]];
  });
  return { method: r.method.trim().toUpperCase(), url: r.url.trim(), headers, body: r.body };
}

export function registerTraffic(): void {
  recorder = new TrafficRecorder((s: TrafficState) => send(IPC.trafficEvent, s));
  const rec = recorder;
  setBrowserTap((wc) => rec.tap(wc));

  ipcMain.handle(IPC.trafficState, (event) => (trusted(event), rec.state()));
  ipcMain.handle(IPC.trafficRecord, (event, on: unknown) => (trusted(event), rec.setRecording(on === true)));
  ipcMain.handle(IPC.trafficClear, (event) => (trusted(event), rec.clear()));
  ipcMain.handle(IPC.trafficDetail, (event, id: unknown) => {
    trusted(event);
    if (typeof id !== "string") throw new Error("pedido inválido");
    return rec.detail(id);
  });
  ipcMain.handle(IPC.trafficSend, async (event, projectId: unknown, fromId: unknown, req: unknown) => {
    trusted(event);
    const project = projectOrThrow(projectId);
    if (typeof fromId !== "string") throw new Error("pedido inválido");
    const r = requestOf(req);
    audit({ kind: "terminal", repo: project.repo, command: `Tráfego: ${r.method} ${r.url.slice(0, 200)}` });
    return rec.send(fromId, r, getSettings().zapRun(project.id).neverAttack);
  });
  ipcMain.handle(IPC.trafficFuzz, (event, projectId: unknown, fromId: unknown, req: unknown, payloads: unknown): string => {
    trusted(event);
    const project = projectOrThrow(projectId);
    if (typeof fromId !== "string" || !Array.isArray(payloads)) throw new Error("pedido inválido");
    const list = payloads.filter((p): p is string => typeof p === "string" && p.length <= 2_000);
    if (!list.length) throw new Error("escolha ao menos uma lista");
    const r = requestOf(req);
    const runId = randomUUID();
    audit({ kind: "terminal", repo: project.repo, command: `Tráfego: Fuzz com ${list.length} valores em ${r.method} ${r.url.slice(0, 200)}` });
    rec.fuzz(runId, fromId, r, list, getSettings().zapRun(project.id).neverAttack, (p: FuzzProgress) => send(IPC.trafficFuzzEvent, p));
    return runId;
  });
  ipcMain.handle(IPC.trafficFuzzStop, (event, runId: unknown) => {
    trusted(event);
    if (typeof runId === "string") rec.stopFuzz(runId);
  });
}
