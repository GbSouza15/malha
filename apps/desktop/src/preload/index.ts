import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron";
import type { GateRequest, RunEvent } from "@malha/engine/types";
import type { AccountStatus, ActiveRunInfo, AskResolved, ChatEvent, Look, MediaState, NotchAction, PermissionPrompt, TicketRecord, UpdateStatus } from "../shared/api";
import type { TriggerStatus } from "../shared/triggers";
import { IPC, type MalhaApi } from "../shared/api";

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const handler = (_: IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const api: MalhaApi = {
  account: {
    status: () => ipcRenderer.invoke(IPC.accountStatus),
    signup: (email, password) => ipcRenderer.invoke(IPC.accountSignup, email, password),
    login: (email, password) => ipcRenderer.invoke(IPC.accountLogin, email, password),
    logout: () => ipcRenderer.invoke(IPC.accountLogout),
    refreshLicense: () => ipcRenderer.invoke(IPC.accountRefresh),
    onChange: (cb) => subscribe<AccountStatus>(IPC.accountEvent, cb),
  },
  cloud: {
    list: () => ipcRenderer.invoke(IPC.cloudList),
    open: (id) => ipcRenderer.invoke(IPC.cloudOpen, id),
    save: (args) => ipcRenderer.invoke(IPC.cloudSave, args),
    remove: (id) => ipcRenderer.invoke(IPC.cloudRemove, id),
  },
  templates: {
    remote: () => ipcRenderer.invoke(IPC.templatesRemote),
  },
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    update: (patch) => ipcRenderer.invoke(IPC.settingsUpdate, patch),
    setApiKey: (key) => ipcRenderer.invoke(IPC.settingsSetApiKey, key),
    clearApiKey: () => ipcRenderer.invoke(IPC.settingsClearApiKey),
    testApiKey: (candidate) => ipcRenderer.invoke(IPC.settingsTestApiKey, candidate),
    setSonarToken: (token) => ipcRenderer.invoke(IPC.settingsSetSonarToken, token),
    clearSonarToken: () => ipcRenderer.invoke(IPC.settingsClearSonarToken),
    testSonar: (candidate) => ipcRenderer.invoke(IPC.settingsTestSonar, candidate),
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
  file: {
    open: () => ipcRenderer.invoke(IPC.fileOpen),
    save: (args) => ipcRenderer.invoke(IPC.fileSave, args),
    recent: () => ipcRenderer.invoke(IPC.fileRecent),
    openRecent: (path) => ipcRenderer.invoke(IPC.fileOpenRecent, path),
    forget: (path) => ipcRenderer.invoke(IPC.fileForget, path),
    assign: (path, projectId) => ipcRenderer.invoke(IPC.fileAssign, path, projectId),
  },
  tickets: {
    issues: (repo) => ipcRenderer.invoke(IPC.ticketsIssues, repo),
    list: (repo) => ipcRenderer.invoke(IPC.ticketsList, repo),
    start: (args) => ipcRenderer.invoke(IPC.ticketsStart, args),
    onChanged: (cb) => subscribe<TicketRecord>(IPC.ticketsChanged, cb),
  },
  timeline: {
    list: (args) => ipcRenderer.invoke(IPC.timelineList, args),
    exportCsv: (text, suggestedName) => ipcRenderer.invoke(IPC.timelineExport, text, suggestedName),
  },
  packages: {
    export: (what) => ipcRenderer.invoke(IPC.packageExport, what),
    open: (text) => ipcRenderer.invoke(IPC.packageOpen, text),
    import: (args) => ipcRenderer.invoke(IPC.packageImport, args),
  },
  mcp: {
    list: () => ipcRenderer.invoke(IPC.mcpList),
    save: (input) => ipcRenderer.invoke(IPC.mcpSave, input),
    remove: (id) => ipcRenderer.invoke(IPC.mcpRemove, id),
    test: (id) => ipcRenderer.invoke(IPC.mcpTest, id),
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
  },
  models: {
    list: (refresh) => ipcRenderer.invoke(IPC.modelsList, refresh),
  },
  pickDirectory: () => ipcRenderer.invoke(IPC.pickDirectory),
  home: {
    photo: (index) => ipcRenderer.invoke(IPC.homePhoto, index),
  },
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
  workspace: {
    integrate: (runId) => ipcRenderer.invoke(IPC.workspaceIntegrate, runId),
    discard: (runId) => ipcRenderer.invoke(IPC.workspaceDiscard, runId),
    reveal: (runId) => ipcRenderer.invoke(IPC.workspaceReveal, runId),
  },
  merge: {
    preview: (repo, target, source) => ipcRenderer.invoke(IPC.mergePreview, repo, target, source),
    start: (args) => ipcRenderer.invoke(IPC.mergeStart, args),
    state: (id) => ipcRenderer.invoke(IPC.mergeState, id),
    resolve: (id, path, choice) => ipcRenderer.invoke(IPC.mergeResolve, id, path, choice),
    agent: (id) => ipcRenderer.invoke(IPC.mergeAgent, id),
    finish: (id) => ipcRenderer.invoke(IPC.mergeFinish, id),
    abort: (id) => ipcRenderer.invoke(IPC.mergeAbort, id),
    undo: (undoId) => ipcRenderer.invoke(IPC.mergeUndo, undoId),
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
  github: {
    available: () => ipcRenderer.invoke(IPC.githubAvailable),
    pullRequest: (args) => ipcRenderer.invoke(IPC.githubPullRequest, args),
  },
  review: {
    runs: () => ipcRenderer.invoke(IPC.reviewRuns),
    branches: (repo) => ipcRenderer.invoke(IPC.reviewBranches, repo),
    open: (source) => ipcRenderer.invoke(IPC.reviewOpen, source),
    reject: (runId, path, hunk) => ipcRenderer.invoke(IPC.reviewReject, runId, path, hunk),
    fix: (args) => ipcRenderer.invoke(IPC.reviewFix, args),
    pullRequests: (repo) => ipcRenderer.invoke(IPC.reviewPullRequests, repo),
    agentReview: (args) => ipcRenderer.invoke(IPC.reviewAgent, args),
    submitReview: (args) => ipcRenderer.invoke(IPC.reviewSubmit, args),
  },
  triggers: {
    list: () => ipcRenderer.invoke(IPC.triggersList),
    activate: (graph, nodeId) => ipcRenderer.invoke(IPC.triggersActivate, graph, nodeId),
    setEnabled: (id, enabled) => ipcRenderer.invoke(IPC.triggersSetEnabled, id, enabled),
    remove: (id) => ipcRenderer.invoke(IPC.triggersRemove, id),
    runNow: (id) => ipcRenderer.invoke(IPC.triggersRunNow, id),
    onChange: (cb) => subscribe<TriggerStatus[]>(IPC.triggersChanged, cb),
    onFired: (cb) => subscribe<{ name: string; runId: string }>(IPC.triggersFired, cb),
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
    onEvent: (cb) => subscribe<ChatEvent>(IPC.chatEvent, cb),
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
