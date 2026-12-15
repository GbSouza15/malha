import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, dialog, ipcMain } from "electron";
import { IPC, type SecPrepEvent } from "../../shared/api";
import { reportMarkdown, type SecMode, type SecTest } from "../../shared/secAgent";
import { findOnPath } from "../models";
import { isLocalUrl } from "../proc";
import { recheckFinding, saveTest, savedTests, SecRun } from "../secAgent";
import { loginWithBrowser } from "../secLogin";
import { prepareTools, removeTools, toolsImageState, type ToolsImageState } from "../secTools";
import { dockerState } from "../sonar-setup";
import { appCheck, folderOf } from "./security";
import { audit, getSettings, mainWindowOf, trusted } from "./context";
import { projectOrThrow } from "./projects";
import { makeRunner } from "./runners";

// O agente de segurança: preparar as ferramentas (uma vez), rodar um teste por projeto, responder às perguntas dele e
// ler os relatórios guardados.

const runs = new Map<string, SecRun>();
let preparing: AbortController | null = null;

const send = (channel: string, payload: unknown) => {
  const win = mainWindowOf();
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
};

async function dockerReady(): Promise<string> {
  const docker = findOnPath("docker");
  if (!docker) throw new Error("as ferramentas rodam no Docker: instale o Docker Desktop");
  if (!(await dockerState(findOnPath)).running) throw new Error("o Docker não está rodando: abra o Docker Desktop e espere ele ficar pronto");
  return docker;
}

async function imageState(): Promise<ToolsImageState> {
  const docker = findOnPath("docker");
  return toolsImageState(docker, docker ? (await dockerState(findOnPath)).running : false);
}

/** Os testes de um projeto: o que está rodando primeiro, depois os guardados (o mais novo antes). */
function testsOf(projectId: string): SecTest[] {
  const live = runs.get(projectId)?.test;
  const saved = savedTests(projectId).filter((t) => t.id !== live?.id);
  return live ? [live, ...saved] : saved;
}

export function registerSecAgent(): void {
  ipcMain.handle(IPC.secAgentTools, (event) => (trusted(event), imageState()));

  // Baixar e montar só vêm de um clique na tela (que diz o tamanho e pede confirmação).
  ipcMain.handle(IPC.secAgentPrepare, async (event, force: unknown) => {
    trusted(event);
    if (preparing) throw new Error("as ferramentas já estão sendo preparadas");
    const docker = await dockerReady();
    preparing = new AbortController();
    audit({ kind: "terminal", command: "Agente de segurança: preparar as ferramentas (baixar o ZAP e montar malha-seguranca)" });
    try {
      await prepareTools(docker, {
        force: force === true,
        signal: preparing.signal,
        onStep: (step, state) => send(IPC.secAgentPrep, { step, state } satisfies SecPrepEvent),
        onLine: (line) => send(IPC.secAgentPrep, { line } satisfies SecPrepEvent),
      });
    } finally {
      preparing = null;
      send(IPC.secAgentPrep, { done: true } satisfies SecPrepEvent);
    }
    return imageState();
  });

  ipcMain.handle(IPC.secAgentCancelPrepare, (event) => {
    trusted(event);
    preparing?.abort();
  });

  ipcMain.handle(IPC.secAgentRemove, async (event) => {
    trusted(event);
    if (runs.size || preparing) throw new Error("espere o teste ou a preparação terminar");
    await removeTools(await dockerReady());
    return imageState();
  });

  ipcMain.handle(IPC.secAgentList, (event, projectId: unknown): SecTest[] => {
    trusted(event);
    return testsOf(projectOrThrow(projectId).id);
  });

  ipcMain.handle(IPC.secAgentStart, async (event, projectId: unknown, conversationId: unknown, url: unknown, mode: unknown): Promise<SecTest> => {
    trusted(event);
    const project = projectOrThrow(projectId);
    if (runs.has(project.id)) throw new Error("já tem um teste de segurança rodando neste projeto");
    if (typeof url !== "string" || !isLocalUrl(url)) throw new Error("suba o app no Terminal ou defina um endereço fixo (só localhost)");
    const docker = await dockerReady();
    const state = await toolsImageState(docker, true);
    if (!state.tools || !state.zap) throw new Error("prepare as ferramentas primeiro, em Segurança › Agente de segurança");
    const { cwd } = folderOf(project.id, conversationId);
    const cfg = getSettings().zapRun(project.id);
    const run = new SecRun({
      project,
      conversationId: typeof conversationId === "string" ? conversationId : null,
      cwd,
      url,
      mode: (mode === "light" ? "light" : "full") satisfies SecMode,
      docker,
      config: { never: cfg.neverAttack, api: cfg.api, ...(cfg.login ? { login: cfg.login } : {}), ...(cfg.loginB ? { loginB: cfg.loginB } : {}), ...(cfg.auth ? { auth: cfg.auth } : {}) },
      runnerFor: (graph) => makeRunner(graph),
      zap: async (active) => (await appCheck(project.id, url, active, { broadcast: true })).findings,
      onChange: (t) => send(IPC.secAgentUpdate, t),
      audit: (command) => audit({ kind: "terminal", repo: project.repo, command }),
    });
    runs.set(project.id, run);
    void run.run().finally(() => {
      runs.delete(project.id);
      saveTest(run.test);
      send(IPC.secAgentUpdate, run.test);
    });
    return run.test;
  });

  ipcMain.handle(IPC.secAgentCancel, (event, projectId: unknown) => {
    trusted(event);
    if (typeof projectId === "string") runs.get(projectId)?.cancel();
  });

  ipcMain.handle(IPC.secAgentAnswer, (event, projectId: unknown, askId: unknown, ok: unknown) => {
    trusted(event);
    if (typeof projectId !== "string" || typeof askId !== "string") return false;
    return runs.get(projectId)?.answer(askId, ok === true) ?? false;
  });

  ipcMain.handle(IPC.secAgentRecheck, async (event, projectId: unknown, testId: unknown, findingId: unknown): Promise<SecTest> => {
    trusted(event);
    const project = projectOrThrow(projectId);
    const test = savedTests(project.id).find((t) => t.id === testId);
    const finding = test?.findings.find((f) => f.id === findingId);
    if (!test || !finding) throw new Error("achado não encontrado");
    if (!isLocalUrl(test.url)) throw new Error("só apps deste computador (localhost)");
    const cfg = getSettings().zapRun(project.id);
    finding.recheck = await recheckFinding({ url: test.url, finding, config: { never: cfg.neverAttack, api: cfg.api, ...(cfg.login ? { login: cfg.login } : {}), ...(cfg.loginB ? { loginB: cfg.loginB } : {}), ...(cfg.auth ? { auth: cfg.auth } : {}) } });
    saveTest(test);
    return test;
  });

  ipcMain.handle(IPC.secAgentTestLogin, async (event, projectId: unknown, url: unknown, user: unknown): Promise<{ ok: boolean; detail: string }> => {
    trusted(event);
    const project = projectOrThrow(projectId);
    if (typeof url !== "string" || !isLocalUrl(url)) throw new Error("suba o app no Terminal ou defina um endereço fixo (só localhost)");
    const cfg = getSettings().zapRun(project.id);
    const l = user === "B" ? cfg.loginB : cfg.login;
    if (!l) throw new Error("preencha a página de login, a página de quem entrou, o usuário e a senha");
    const r = await loginWithBrowser({ origin: new URL(url).origin, loginPath: l.loginPath, checkPath: l.checkPath, username: l.username, password: l.password });
    return { ok: r.ok, detail: r.detail };
  });

  ipcMain.handle(IPC.secAgentExport, async (event, projectId: unknown, testId: unknown): Promise<string | null> => {
    const win = trusted(event);
    const project = projectOrThrow(projectId);
    const test = testsOf(project.id).find((t) => t.id === testId);
    if (!test) throw new Error("teste não encontrado");
    const day = test.startedAt.slice(0, 10);
    const res = await dialog.showSaveDialog(win, { title: "Salvar relatório", defaultPath: join(app.getPath("documents"), `seguranca-${project.name.replace(/[^\w-]+/g, "-")}-${day}.md`), filters: [{ name: "Markdown", extensions: ["md"] }] });
    if (res.canceled || !res.filePath) return null;
    writeFileSync(res.filePath, reportMarkdown(test, project.name), "utf8");
    return res.filePath;
  });
}

/** Ao fechar o app: para os testes (os containers e a rede saem no fim de cada um). */
export function stopSecAgents(): void {
  for (const r of runs.values()) r.cancel();
  preparing?.abort();
}
