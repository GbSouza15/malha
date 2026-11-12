import { create } from "zustand";
import type { AppInfo, UpdateStatus } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { t } from "../lib/i18n";
import { useUi } from "./ui";

interface UpdateState {
  info: AppInfo | null;
  status: UpdateStatus;
  /** Lê versão e estado e passa a ouvir as mudanças (uma única vez). */
  init(): void;
  /** Procura agora e avisa o resultado (é o clique do usuário na versão). */
  check(): Promise<void>;
  /** Reinicia para instalar a atualização baixada (pede confirmação). */
  install(): Promise<void>;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

let started = false;

export const useUpdate = create<UpdateState>((set, get) => ({
  info: null,
  status: { state: "idle" },

  init() {
    if (started) return;
    started = true;
    void bridge.app.info().then((info) => set({ info }));
    void bridge.app.update.status().then((status) => set({ status }));
    bridge.app.update.onStatus((status) => set({ status }));
  },

  async check() {
    const { notify } = useUi.getState();
    try {
      const status = await bridge.app.update.check();
      set({ status });
      if (status.state === "none") notify({ kind: "info", text: t("Você já está na versão mais recente.") });
      else if (status.state === "disabled") notify({ kind: "info", text: t("Atualizações desativadas: {reason}.", { reason: status.reason }) });
      else if (status.state === "error") notify({ kind: "error", text: t("Não foi possível procurar atualizações: {message}", { message: status.message }) });
    } catch (err) {
      notify({ kind: "error", text: t("Não foi possível procurar atualizações: {message}", { message: errorText(err) }) });
    }
  },

  async install() {
    const { status } = get();
    if (status.state !== "ready") return;
    const ok = window.confirm(
      t("Reiniciar o Malha para instalar a versão {version}?\n\nO app fecha, atualiza e abre de novo. Seus pipelines salvos e o histórico não são afetados.", { version: status.version }),
    );
    if (!ok) return;
    try {
      await bridge.app.update.install();
    } catch (err) {
      useUi.getState().notify({ kind: "error", text: errorText(err) });
    }
  },
}));
