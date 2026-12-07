import { create } from "zustand";
import type { ActionPublic, ActionRunResult } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { t } from "../lib/i18n";
import { useUi } from "./ui";

// As Ações instaladas (as credenciais nunca chegam aqui: só quais faltam).

interface ActionsState {
  list: ActionPublic[];
  loaded: boolean;
  load(): Promise<void>;
  /** origin "catalog": veio do catálogo do servidor (conta a instalação lá). */
  install(manifest: unknown, origin?: "catalog"): Promise<ActionPublic | null>;
  setCredentials(id: string, values: Record<string, string>): Promise<boolean>;
  setConfirm(id: string, confirm: boolean): Promise<void>;
  remove(id: string): Promise<void>;
  test(id: string, inputs: Record<string, unknown>): Promise<{ ok: true; result: ActionRunResult } | { ok: false; error: string }>;
}

const fail = (err: unknown) => useUi.getState().notify({ kind: "error", text: errorText(err) });
const put = (list: ActionPublic[], a: ActionPublic) => [...list.filter((x) => x.manifest.id !== a.manifest.id), a].sort((x, y) => x.installedAt.localeCompare(y.installedAt));

export const useActions = create<ActionsState>((set, get) => ({
  list: [],
  loaded: false,
  async load() {
    try {
      set({ list: await bridge.actions.list(), loaded: true });
    } catch (err) {
      set({ loaded: true });
      fail(err);
    }
  },
  async install(manifest, origin) {
    try {
      const a = await bridge.actions.install(manifest, origin);
      set({ list: put(get().list, a) });
      useUi.getState().notify({ kind: "info", text: a.missing.length ? t("“{name}” instalada: falta preencher as credenciais.", { name: a.manifest.name }) : t("“{name}” instalada.", { name: a.manifest.name }) });
      return a;
    } catch (err) {
      fail(err);
      return null;
    }
  },
  async setCredentials(id, values) {
    try {
      const a = await bridge.actions.setCredentials(id, values);
      set({ list: put(get().list, a) });
      useUi.getState().notify({ kind: "info", text: t("Credenciais guardadas, cifradas neste computador.") });
      return true;
    } catch (err) {
      fail(err);
      return false;
    }
  },
  async setConfirm(id, confirm) {
    try {
      const a = await bridge.actions.setConfirm(id, confirm);
      set({ list: put(get().list, a) });
    } catch (err) {
      fail(err);
    }
  },
  async remove(id) {
    try {
      await bridge.actions.remove(id);
      set({ list: get().list.filter((x) => x.manifest.id !== id) });
    } catch (err) {
      fail(err);
    }
  },
  async test(id, inputs) {
    try {
      return { ok: true, result: await bridge.actions.test(id, inputs) };
    } catch (err) {
      return { ok: false, error: errorText(err) };
    }
  },
}));
