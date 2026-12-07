import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { ipcMain, shell } from "electron";
import { argvSpawnSpec, findExecutable } from "@malha/engine";
import { detectAppCommand, isLocalUrl, ProcManager } from "../proc";
import { IPC, type ProcInfo } from "../../shared/api";
import { audit, mainWindowOf, trusted } from "./context";
import { projectOrThrow } from "./projects";

// O app do projeto rodando, o terminal da Conversa e "abrir no VS Code". Tudo na pasta do projeto, iniciado por você.

const send = (channel: string, payload: unknown) => {
  const win = mainWindowOf();
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
};

export const procs = new ProcManager({
  output: (e) => send(IPC.consoleOutput, e),
  exit: (e) => send(IPC.consoleExit, e),
});

/** Para tudo o que a Conversa abriu (ao fechar o Malha). */
export const stopAllProcs = () => procs.stopAll();

const procOrThrow = (id: unknown): ProcInfo => {
  const p = typeof id === "string" ? procs.get(id) : null;
  if (!p) throw new Error("processo não encontrado");
  return p;
};

/** O VS Code instalado: o `code` do PATH ou o Code.exe da instalação padrão. */
function findVsCode(): string | null {
  const onPath = findExecutable("code");
  if (onPath) return onPath;
  if (process.platform !== "win32") return null;
  for (const base of [process.env["LOCALAPPDATA"] && join(process.env["LOCALAPPDATA"], "Programs"), process.env["ProgramFiles"], process.env["ProgramFiles(x86)"]]) {
    if (!base) continue;
    const exe = join(base, "Microsoft VS Code", "Code.exe");
    if (existsSync(exe)) return exe;
  }
  return null;
}

export function registerConsole(): void {
  ipcMain.handle(IPC.consoleList, (event, projectId: unknown): ProcInfo[] => {
    trusted(event);
    return procs.list(projectOrThrow(projectId).id);
  });

  ipcMain.handle(IPC.consoleAppCommand, (event, projectId: unknown): string | null => {
    trusted(event);
    return detectAppCommand(projectOrThrow(projectId).repo);
  });

  ipcMain.handle(IPC.consoleStartApp, (event, projectId: unknown): ProcInfo => {
    trusted(event);
    const p = projectOrThrow(projectId);
    const command = detectAppCommand(p.repo);
    if (!command) throw new Error("não achei como rodar este app (um script dev, start, serve ou preview no package.json)");
    return procs.start({ projectId: p.id, kind: "app", command, cwd: p.repo });
  });

  ipcMain.handle(IPC.consoleRun, (event, projectId: unknown, command: unknown): ProcInfo => {
    trusted(event);
    const p = projectOrThrow(projectId);
    if (typeof command !== "string") throw new Error("comando inválido");
    const info = procs.start({ projectId: p.id, kind: "cmd", command, cwd: p.repo });
    audit({ kind: "terminal", repo: p.repo, command: info.command });
    return info;
  });

  ipcMain.handle(IPC.consoleStop, (event, id: unknown) => {
    trusted(event);
    procs.stop(procOrThrow(id).id);
  });

  ipcMain.handle(IPC.consoleOpenUrl, async (event, id: unknown) => {
    trusted(event);
    const url = procOrThrow(id).url;
    // Só o endereço local que o próprio app anunciou.
    if (!url || !isLocalUrl(url)) throw new Error("o app ainda não disse em que endereço está");
    await shell.openExternal(url);
  });

  ipcMain.handle(IPC.consoleOpenEditor, (event, projectId: unknown, file: unknown) => {
    trusted(event);
    const p = projectOrThrow(projectId);
    const root = resolve(p.repo);
    let target = root;
    if (typeof file === "string" && file) {
      const full = resolve(root, file);
      const rel = relative(root, full);
      if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new Error("arquivo fora do projeto");
      target = full;
    }
    const code = findVsCode();
    if (!code) throw new Error("não achei o VS Code. Instale em https://code.visualstudio.com (ou adicione o comando \"code\" ao PATH).");
    // Pasta e arquivo vão como argumentos (sem shell); o code.cmd passa pelo cmd com cada argumento escapado.
    const args = target === root ? [root] : [root, "--goto", target];
    const spec = argvSpawnSpec(code, args);
    const child = spawn(spec.command, spec.args, { detached: true, stdio: "ignore", windowsHide: true, windowsVerbatimArguments: spec.verbatim });
    child.on("error", () => undefined);
    child.unref();
  });
}
