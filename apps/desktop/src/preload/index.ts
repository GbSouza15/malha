import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron";
import type { GateRequest, RunEvent } from "@malha/engine/types";
import type { ActiveRunInfo, AskResolved, ChatEvent, Look, ReceiptEvent, MediaState, NotchAction, OpenSessionTarget, PermissionPrompt, BrowserState, PtyInfo, UpdateStatus } from "../shared/api";
import { IPC, type MalhaApi } from "../shared/api";
import type { SecurityLog } from "../shared/security";

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const handler = (_: IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const api: MalhaApi = {
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    update: (patch) => ipcRenderer.invoke(IPC.settingsUpdate, patch),
    setApiKey: (key) => ipcRenderer.invoke(IPC.settingsSetApiKey, key),
    clearApiKey: () => ipcRenderer.invoke(IPC.settingsClearApiKey),
    testApiKey: (candidate) => ipcRenderer.invoke(IPC.settingsTestApiKey, candidate),
    setSonarToken: (token) => ipcRenderer.invoke(IPC.settingsSetSonarToken, token),
    clearSonarToken: () => ipcRenderer.invoke(IPC.settingsClearSonarToken),
    testSonar: (candidate) => ipcRenderer.invoke(IPC.settingsTestSonar, candidate),
    installed: () => ipcRenderer.invoke(IPC.settingsInstalled),
  },
  app: {
    info: () => ipcRenderer.invoke(IPC.appInfo),
    update: {
      status: () => ipcRenderer.invoke(IPC.updateStatus),
      check: () => ipcRenderer.invoke(IPC.updateCheck),
      install: () => ipcRenderer.invoke(IPC.updateInstall),
      onStatus: (cb) => subscribe<UpdateStatus>(IPC.updateEvent, cb),
    },
  },
  mcp: {
    list: () => ipcRenderer.invoke(IPC.mcpList),
    save: (input) => ipcRenderer.invoke(IPC.mcpSave, input),
    remove: (id) => ipcRenderer.invoke(IPC.mcpRemove, id),
    test: (id) => ipcRenderer.invoke(IPC.mcpTest, id),
  },
  skills: {
    list: () => ipcRenderer.invoke(IPC.skillsList),
    search: (q) => ipcRenderer.invoke(IPC.skillsSearch, q),
    preview: (source, slug) => ipcRenderer.invoke(IPC.skillsPreview, source, slug),
    install: (source, slug, hash, usedBy) => ipcRenderer.invoke(IPC.skillsInstall, source, slug, hash, usedBy),
    remove: (id) => ipcRenderer.invoke(IPC.skillsRemove, id),
    setUsedBy: (id, usedBy) => ipcRenderer.invoke(IPC.skillsUsedBy, id, usedBy),
  },
  security: {
    code: (projectId, conversationId, analyze) => ipcRenderer.invoke(IPC.securityCode, projectId, conversationId, analyze),
    app: (projectId, url, active) => ipcRenderer.invoke(IPC.securityApp, projectId, url, active),
    cancel: (projectId) => ipcRenderer.invoke(IPC.securityCancel, projectId),
    onLog: (cb) => subscribe<SecurityLog>(IPC.securityLog, cb),
  },
  lessons: {
    list: (key) => ipcRenderer.invoke(IPC.lessonsList, key),
    save: (input) => ipcRenderer.invoke(IPC.lessonsSave, input),
    remove: (id) => ipcRenderer.invoke(IPC.lessonsRemove, id),
    fromRun: (args) => ipcRenderer.invoke(IPC.lessonsFromRun, args),
  },
  projects: {
    list: () => ipcRenderer.invoke(IPC.projectsList),
    save: (input) => ipcRenderer.invoke(IPC.projectsSave, input),
    remove: (id) => ipcRenderer.invoke(IPC.projectsRemove, id),
    map: (id) => ipcRenderer.invoke(IPC.projectsMap, id),
    setMemory: (id, memory) => ipcRenderer.invoke(IPC.projectsSetMemory, id, memory),
    status: (id) => ipcRenderer.invoke(IPC.projectsStatus, id),
    instructions: (id) => ipcRenderer.invoke(IPC.projectsInstructions, id),
    setInstructions: (id, text) => ipcRenderer.invoke(IPC.projectsSetInstructions, id, text),
    setTeam: (id, team) => ipcRenderer.invoke(IPC.projectsSetTeam, id, team),
    files: (id, query) => ipcRenderer.invoke(IPC.projectsFiles, id, query),
    checks: (id) => ipcRenderer.invoke(IPC.projectsChecks, id),
    setChecks: (id, kinds) => ipcRenderer.invoke(IPC.projectsSetChecks, id, kinds),
    setConnectors: (id, connectors) => ipcRenderer.invoke(IPC.projectsSetConnectors, id, connectors),
  },
  models: {
    list: (refresh) => ipcRenderer.invoke(IPC.modelsList, refresh),
  },
  pickDirectory: () => ipcRenderer.invoke(IPC.pickDirectory),
  sonarSetup: {
    docker: () => ipcRenderer.invoke(IPC.sonarSetupDocker),
    openDocker: () => ipcRenderer.invoke(IPC.sonarSetupOpenDocker),
    start: () => ipcRenderer.invoke(IPC.sonarSetupStart),
    status: () => ipcRenderer.invoke(IPC.sonarSetupStatus),
    generateToken: (login, password) => ipcRenderer.invoke(IPC.sonarSetupToken, login, password),
    open: (path) => ipcRenderer.invoke(IPC.sonarSetupOpen, path),
    openDocs: (which) => ipcRenderer.invoke(IPC.sonarSetupDocs, which),
    onLog: (cb) => subscribe<string>(IPC.sonarSetupLog, cb),
  },
  files: {
    pick: () => ipcRenderer.invoke(IPC.filesPick),
    fromData: (name, bytes) => ipcRenderer.invoke(IPC.filesFromData, name, bytes),
    fromPaths: (paths) => ipcRenderer.invoke(IPC.filesFromPaths, paths),
    pathOf: (file) => {
      try {
        return webUtils.getPathForFile(file) || null;
      } catch {
        return null;
      }
    },
    preview: (path) => ipcRenderer.invoke(IPC.filesPreview, path),
    open: (path) => ipcRenderer.invoke(IPC.filesOpen, path),
    reveal: (path) => ipcRenderer.invoke(IPC.filesReveal, path),
  },
  history: {
    list: () => ipcRenderer.invoke(IPC.historyList),
    events: (runId) => ipcRenderer.invoke(IPC.historyEvents, runId),
  },
  notch: {
    state: () => ipcRenderer.invoke(IPC.notchState),
    respondGate: (runId, nodeId, approved) => ipcRenderer.invoke(IPC.notchGate, runId, nodeId, approved),
    respondPermission: (runId, requestId, allow) => ipcRenderer.invoke(IPC.notchPermission, runId, requestId, allow),
    media: (cmd) => ipcRenderer.invoke(IPC.notchMediaControl, cmd),
    action: (action) => ipcRenderer.invoke(IPC.notchAction, action),
    setShape: (rect) => ipcRenderer.invoke(IPC.notchShape, rect),
    onPointer: (cb) => subscribe<boolean>(IPC.notchPointer, cb),
    plans: () => ipcRenderer.invoke(IPC.notchPlans),
    claudeDays: () => ipcRenderer.invoke(IPC.notchSpend),
    auth: () => ipcRenderer.invoke(IPC.notchAuth),
    onMedia: (cb) => subscribe<MediaState | null>(IPC.notchMedia, cb),
    onTop: (cb) => subscribe<boolean>(IPC.notchTop, cb),
    onLook: (cb) => subscribe<Look>(IPC.notchLook, cb),
    onAskResolved: (cb) => subscribe<AskResolved>(IPC.askResolved, cb),
  },
  ui: {
    onNavigate: (cb) => subscribe<NotchAction>(IPC.uiNavigate, cb),
    onOpenSession: (cb) => subscribe<OpenSessionTarget>(IPC.uiOpenSession, cb),
    onPalette: (cb) => subscribe<void>(IPC.uiPalette, () => cb()),
  },
  claudeAuth: {
    state: () => ipcRenderer.invoke(IPC.claudeAuthState),
    login: () => ipcRenderer.invoke(IPC.claudeAuthLogin),
    sendCode: (code) => ipcRenderer.invoke(IPC.claudeAuthCode, code),
    cancel: () => ipcRenderer.invoke(IPC.claudeAuthCancel),
    openLink: () => ipcRenderer.invoke(IPC.claudeAuthOpen),
    onUrl: (cb) => subscribe<string>(IPC.claudeAuthUrl, cb),
  },
  githubSetup: {
    state: () => ipcRenderer.invoke(IPC.githubSetupState),
    install: () => ipcRenderer.invoke(IPC.githubSetupInstall),
    login: () => ipcRenderer.invoke(IPC.githubSetupLogin),
    cancelLogin: () => ipcRenderer.invoke(IPC.githubSetupCancel),
    open: (which) => ipcRenderer.invoke(IPC.githubSetupOpen, which),
    onLog: (cb) => subscribe<string>(IPC.githubSetupLog, cb),
    onCode: (cb) => subscribe<string>(IPC.githubSetupCode, cb),
  },
  agents: {
    list: () => ipcRenderer.invoke(IPC.agentsList),
    save: (input) => ipcRenderer.invoke(IPC.agentsSave, input),
    remove: (id) => ipcRenderer.invoke(IPC.agentsRemove, id),
  },
  usage: {
    plans: (refresh) => ipcRenderer.invoke(IPC.usagePlans, refresh),
    activity: () => ipcRenderer.invoke(IPC.usageActivity),
  },
  chat: {
    list: (graphId) => ipcRenderer.invoke(IPC.chatList, graphId),
    create: (args) => ipcRenderer.invoke(IPC.chatCreate, args),
    messages: (id, graph) => ipcRenderer.invoke(IPC.chatMessages, id, graph),
    send: (args) => ipcRenderer.invoke(IPC.chatSend, args),
    cancel: (id) => ipcRenderer.invoke(IPC.chatCancel, id),
    integrate: (id) => ipcRenderer.invoke(IPC.chatIntegrate, id),
    discard: (id) => ipcRenderer.invoke(IPC.chatDiscard, id),
    reveal: (id) => ipcRenderer.invoke(IPC.chatReveal, id),
    note: (id, nodeId, text) => ipcRenderer.invoke(IPC.chatNote, id, nodeId, text),
    notes: (id) => ipcRenderer.invoke(IPC.chatNotes, id),
    changes: (id, runId) => ipcRenderer.invoke(IPC.chatChanges, id, runId),
    undo: (id, runId) => ipcRenderer.invoke(IPC.chatUndo, id, runId),
    pullRequest: (id) => ipcRenderer.invoke(IPC.chatPullRequest, id),
    prStatus: (id) => ipcRenderer.invoke(IPC.chatPrStatus, id),
    prFeedback: (id) => ipcRenderer.invoke(IPC.chatPrFeedback, id),
    prPush: (id) => ipcRenderer.invoke(IPC.chatPrPush, id),
    sessionChanges: (id) => ipcRenderer.invoke(IPC.chatSessionChanges, id),
    commit: (id, message) => ipcRenderer.invoke(IPC.chatCommit, id, message),
    onEvent: (cb) => subscribe<ChatEvent>(IPC.chatEvent, cb),
    onReceipt: (cb) => subscribe<ReceiptEvent>(IPC.chatReceipt, cb),
  },
  browser: {
    state: () => ipcRenderer.invoke(IPC.browserState),
    place: (bounds) => ipcRenderer.invoke(IPC.browserPlace, bounds),
    open: (url) => ipcRenderer.invoke(IPC.browserOpen, url),
    back: () => ipcRenderer.invoke(IPC.browserBack),
    forward: () => ipcRenderer.invoke(IPC.browserForward),
    reload: () => ipcRenderer.invoke(IPC.browserReload),
    clearData: () => ipcRenderer.invoke(IPC.browserClearData),
    pick: () => ipcRenderer.invoke(IPC.browserPick),
    pickCancel: () => ipcRenderer.invoke(IPC.browserPickCancel),
    onState: (cb) => subscribe<BrowserState>(IPC.browserStateEvent, cb),
  },
  pty: {
    agents: () => ipcRenderer.invoke(IPC.ptyAgents),
    list: (projectId) => ipcRenderer.invoke(IPC.ptyList, projectId),
    create: (args) => ipcRenderer.invoke(IPC.ptyCreate, args),
    attach: (id) => ipcRenderer.invoke(IPC.ptyAttach, id),
    write: (id, data) => ipcRenderer.invoke(IPC.ptyWrite, id, data),
    resize: (id, cols, rows) => ipcRenderer.invoke(IPC.ptyResize, id, cols, rows),
    close: (id) => ipcRenderer.invoke(IPC.ptyClose, id),
    integrate: (id) => ipcRenderer.invoke(IPC.ptyIntegrate, id),
    discard: (id) => ipcRenderer.invoke(IPC.ptyDiscard, id),
    onData: (cb) => subscribe<{ id: string; data: string }>(IPC.ptyData, cb),
    onState: (cb) => subscribe<PtyInfo>(IPC.ptyState, cb),
    onRemoved: (cb) => subscribe<string>(IPC.ptyRemoved, cb),
  },
  console: {
    list: (projectId) => ipcRenderer.invoke(IPC.consoleList, projectId),
    appCommand: (projectId) => ipcRenderer.invoke(IPC.consoleAppCommand, projectId),
    startApp: (projectId) => ipcRenderer.invoke(IPC.consoleStartApp, projectId),
    run: (projectId, command) => ipcRenderer.invoke(IPC.consoleRun, projectId, command),
    stop: (id) => ipcRenderer.invoke(IPC.consoleStop, id),
    openUrl: (id) => ipcRenderer.invoke(IPC.consoleOpenUrl, id),
    openEditor: (projectId, file) => ipcRenderer.invoke(IPC.consoleOpenEditor, projectId, file),
    onOutput: (cb) => subscribe<{ id: string; lines: string[]; url?: string }>(IPC.consoleOutput, cb),
    onExit: (cb) => subscribe<{ id: string; exitCode: number | null }>(IPC.consoleExit, cb),
  },
  run: {
    start: (args) => ipcRenderer.invoke(IPC.runStart, args),
    resume: (args) => ipcRenderer.invoke(IPC.runResume, args),
    cancel: (runId) => ipcRenderer.invoke(IPC.runCancel, runId),
    active: () => ipcRenderer.invoke(IPC.runActive),
    onActiveChanged: (cb) => subscribe<ActiveRunInfo[]>(IPC.runActiveChanged, cb),
    graph: (runId) => ipcRenderer.invoke(IPC.runGraph, runId),
    onEvent: (cb) => subscribe<RunEvent>(IPC.runEvent, cb),
    onGate: (cb) => subscribe<GateRequest>(IPC.runGate, cb),
    respondGate: (runId, nodeId, decision) => ipcRenderer.invoke(IPC.gateRespond, runId, nodeId, decision),
    onPermission: (cb) => subscribe<PermissionPrompt>(IPC.runPermission, cb),
    respondPermission: (runId, requestId, answer) => ipcRenderer.invoke(IPC.permissionRespond, runId, requestId, answer),
  },
};

contextBridge.exposeInMainWorld("malha", api);
