import { create } from "zustand";
import type { AccountResult, AccountStatus } from "../../../shared/api";
import { bridge } from "../lib/bridge";

interface AccountState {
  status: AccountStatus | null;
  load(): Promise<void>;
  login(email: string, password: string): Promise<AccountResult>;
  signup(email: string, password: string): Promise<AccountResult>;
  logout(): Promise<void>;
  refresh(): Promise<AccountResult>;
  /** Ouve mudanças que o processo principal avisa (licença renovada, sessão vencida). Devolve a função que cancela. */
  listen(): () => void;
}

export const useAccount = create<AccountState>((set) => {
  const apply = (res: AccountResult) => {
    if (res.ok) set({ status: res.status });
    return res;
  };
  return {
    status: null,
    async load() {
      set({ status: await bridge.account.status() });
    },
    async login(email, password) {
      return apply(await bridge.account.login(email, password));
    },
    async signup(email, password) {
      return apply(await bridge.account.signup(email, password));
    },
    async logout() {
      set({ status: await bridge.account.logout() });
    },
    async refresh() {
      return apply(await bridge.account.refreshLicense());
    },
    listen: () => bridge.account.onChange((status) => set({ status })),
  };
});
