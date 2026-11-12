import { create } from "zustand";
import type { UsageActivity, UsagePlans } from "../../../shared/api";
import { bridge } from "../lib/bridge";

// Limites das assinaturas e consumo. Ler é de graça, mas abre o Claude Code e o Codex: o main guarda por um minuto.

interface UsageState {
  plans: UsagePlans | null;
  activity: UsageActivity | null;
  loadingPlans: boolean;
  loadingActivity: boolean;
  loadPlans(refresh?: boolean): Promise<void>;
  loadActivity(): Promise<void>;
}

export const useUsage = create<UsageState>((set, get) => ({
  plans: null,
  activity: null,
  loadingPlans: false,
  loadingActivity: false,
  async loadPlans(refresh = false) {
    if (get().loadingPlans) return;
    set({ loadingPlans: true });
    try {
      set({ plans: await bridge.usage.plans(refresh) });
    } catch {
      // A tela mostra o que tinha; sem dados, "indisponível".
    } finally {
      set({ loadingPlans: false });
    }
  },
  async loadActivity() {
    if (get().loadingActivity) return;
    set({ loadingActivity: true });
    try {
      set({ activity: await bridge.usage.activity() });
    } catch {
      // idem
    } finally {
      set({ loadingActivity: false });
    }
  },
}));
