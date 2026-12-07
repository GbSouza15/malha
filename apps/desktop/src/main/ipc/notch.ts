import { claudeAuthState } from "../claude-auth";
import type { NotchDeps } from "../notch";
import { readLogs, readPlans } from "../usage";
import { getSettings } from "./context";
import { activeList, respondGate, respondPermission } from "./runs";

// O que o entalhe precisa do resto do app (e a opção de mostrá-lo).

// ── Entalhe ──
export let notchSettingListener: ((on: boolean) => void) | null = null;

/** Quem liga e desliga o entalhe quando a opção muda nas Configurações. */
export const onNotchSetting = (cb: (on: boolean) => void) => (notchSettingListener = cb);

export const notchEnabled = () => getSettings().get().notch;

/** Liga ou desliga pela bandeja (a mesma opção das Configurações). */
export function setNotchSetting(on: boolean): void {
  const next = getSettings().update({ notch: on });
  notchSettingListener?.(next.notch);
}

/** O que o entalhe usa do resto do app. */
export function notchDependencies(act: NotchDeps["act"]): NotchDeps {
  return {
    activeRuns: activeList,
    respondGate,
    respondPermission,
    plans: () => readPlans(),
    claudeDays: () => readLogs().then((l) => l.claude),
    authState: () => claudeAuthState(),
    act,
    look: () => getSettings().get().look,
  };
}
