import { readFileSync } from "node:fs";
import { FREE_LIMITS, type PlanLimits } from "@malha/license";

// Planos e limites são CONFIGURAÇÃO do servidor (decisão comercial), não código do app: mudar um número
// aqui vale para as próximas licenças emitidas, sem nova versão do app. Os números abaixo são provisórios.

export interface PlanDef {
  id: string;
  name: string;
  limits: PlanLimits;
}

export const DEFAULT_PLANS: PlanDef[] = [
  { id: "free", name: "Gratuito", limits: { ...FREE_LIMITS } },
  { id: "pro", name: "Pro", limits: { maxCloudGraphs: 100, maxParallelBranches: 16, maxNodesPerGraph: 200 } },
];

export const FREE_PLAN_ID = "free";

const LIMIT_KEYS = ["maxCloudGraphs", "maxParallelBranches", "maxNodesPerGraph"] as const;

/** Lê um arquivo de planos (JSON: lista de { id, name, limits }). Erros de formato falham alto: melhor não subir do que cobrar errado. */
export function loadPlans(file: string): PlanDef[] {
  const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(raw)) throw new Error(`${file}: esperava uma lista de planos`);
  const plans = raw.map((p, i): PlanDef => {
    const o = p as Partial<PlanDef> | null;
    if (!o || typeof o.id !== "string" || !/^[a-z0-9_-]{1,32}$/.test(o.id)) throw new Error(`${file}: plano ${i}: id inválido`);
    if (typeof o.name !== "string" || !o.name) throw new Error(`${file}: plano "${o.id}": falta o nome`);
    const limits = {} as PlanLimits;
    for (const k of LIMIT_KEYS) {
      const v = o.limits?.[k];
      if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw new Error(`${file}: plano "${o.id}": limits.${k} precisa ser um inteiro >= 0`);
      limits[k] = v;
    }
    return { id: o.id, name: o.name, limits };
  });
  if (new Set(plans.map((p) => p.id)).size !== plans.length) throw new Error(`${file}: ids de plano repetidos`);
  if (!plans.some((p) => p.id === FREE_PLAN_ID)) throw new Error(`${file}: precisa existir o plano "${FREE_PLAN_ID}" (é o que vale sem pagamento)`);
  return plans;
}

export class Plans {
  constructor(readonly all: PlanDef[] = DEFAULT_PLANS) {}

  get(id: string): PlanDef | undefined {
    return this.all.find((p) => p.id === id);
  }

  get free(): PlanDef {
    return this.get(FREE_PLAN_ID)!;
  }

  /** O plano que vale agora: o contratado, se ainda não venceu e ainda existe; senão o gratuito. */
  effective(planId: string, expiresAt: string | null, now = new Date()): PlanDef {
    const plan = this.get(planId);
    if (!plan || planId === FREE_PLAN_ID) return this.free;
    if (expiresAt && new Date(expiresAt).getTime() <= now.getTime()) return this.free;
    return plan;
  }
}
