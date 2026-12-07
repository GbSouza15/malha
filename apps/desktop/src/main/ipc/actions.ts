import { ipcMain } from "electron";
import type { ActionManifest, ActionPublic, ActionRunResult } from "../../shared/actions";
import { IPC, type CatalogEntry, type Project } from "../../shared/api";
import { BUILTIN_ACTIONS } from "../../shared/actions";
import { getAccount, getActions, getStore, trusted } from "./context";

// Ações: instalar, preencher credenciais, testar e desinstalar. As credenciais entram por aqui e nunca voltam.

const idOf = (id: unknown): string => {
  if (typeof id !== "string" || !id) throw new Error("Ação inválida");
  return id;
};

export function registerActions(): void {
  ipcMain.handle(IPC.actionsList, (event): ActionPublic[] => (trusted(event), getActions().list()));

  ipcMain.handle(IPC.actionsInstall, (event, manifest: unknown, origin: unknown): ActionPublic => {
    trusted(event);
    const fromCatalog = origin === "catalog";
    const a = getActions().install(manifest, fromCatalog ? "catalog" : undefined);
    if (fromCatalog) void getAccount().catalogCountInstall(a.manifest.id);
    return a;
  });

  ipcMain.handle(IPC.actionsSetCredentials, (event, id: unknown, values: unknown): ActionPublic => (trusted(event), getActions().setCredentials(idOf(id), values)));

  ipcMain.handle(IPC.actionsSetConfirm, (event, id: unknown, confirm: unknown): ActionPublic => (trusted(event), getActions().setConfirm(idOf(id), confirm !== false)));

  ipcMain.handle(IPC.actionsRemove, (event, id: unknown) => {
    trusted(event);
    const key = idOf(id);
    getActions().remove(key);
    // Os projetos que usavam deixam de usar
    for (const p of getStore().listProjects<Project>()) {
      if (!p.actions?.includes(key)) continue;
      const { actions, ...rest } = p;
      const left = actions.filter((x) => x !== key);
      getStore().saveProject(left.length ? { ...rest, actions: left } : rest);
    }
  });

  // Rodar de verdade a partir da tela: o clique em "Testar" é a confirmação.
  ipcMain.handle(IPC.actionsTest, (event, id: unknown, inputs: unknown): Promise<ActionRunResult> => (trusted(event), getActions().run(idOf(id), inputs)));

  ipcMain.handle(IPC.actionsManifest, (event, id: unknown): ActionManifest => (trusted(event), getActions().manifestOf(idOf(id))));

  // ── catálogo no servidor ──
  ipcMain.handle(IPC.catalogList, (event, query: unknown, page: unknown): Promise<CatalogEntry[]> => (trusted(event), getAccount().catalogList(typeof query === "string" ? query : "", typeof page === "number" ? page : 0)));

  ipcMain.handle(IPC.catalogGet, (event, id: unknown) => (trusted(event), getAccount().catalogGet(idOf(id))));

  // Publica exatamente o que está instalado (a definição, nunca as credenciais)
  ipcMain.handle(IPC.catalogPublish, (event, actionId: unknown): Promise<CatalogEntry> => {
    trusted(event);
    const id = idOf(actionId);
    if (BUILTIN_ACTIONS.some((b) => b.id === id)) throw new Error("Esta Ação já vem com o Malha: não precisa publicar.");
    return getAccount().catalogPublish(getActions().manifestOf(id));
  });

  ipcMain.handle(IPC.catalogUnpublish, (event, id: unknown): Promise<void> => (trusted(event), getAccount().catalogUnpublish(idOf(id))));

  ipcMain.handle(IPC.catalogMine, (event): Promise<CatalogEntry[]> => (trusted(event), getAccount().catalogMine()));
}
