import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateLicenseKeys } from "@malha/license";
import type { Db } from "./db.js";
import { FREE_PLAN_ID, type Plans } from "./plans.js";

export const PRIVATE_KEY_FILE = "license-private.pem";

/** Cria o par de chaves das licenças. A privada fica em `dataDir` (só o dono lê); a pública é devolvida para embutir no app. */
export function keygen(dataDir: string, force = false): { publicKey: string; created: boolean } {
  const file = join(dataDir, PRIVATE_KEY_FILE);
  if (existsSync(file) && !force) {
    throw new Error(`${file} já existe. Trocar a chave invalida TODAS as licenças já emitidas e os apps já distribuídos; use --force só se for isso mesmo que você quer.`);
  }
  mkdirSync(dataDir, { recursive: true });
  const keys = generateLicenseKeys();
  writeFileSync(file, keys.privateKeyPem, { mode: 0o600 });
  return { publicKey: keys.publicKey, created: true };
}

export function readPrivateKey(dataDir: string): string {
  const file = join(dataDir, PRIVATE_KEY_FILE);
  if (!existsSync(file)) throw new Error(`Falta a chave de licenças (${file}). Rode: keygen`);
  return readFileSync(file, "utf8");
}

/** Concede um plano a uma conta (cobrança manual por enquanto). `days` vazio = sem vencimento. */
export function grant(db: Db, plans: Plans, email: string, planId: string, days?: number, now = new Date()): { expiresAt: string | null } {
  const plan = plans.get(planId);
  if (!plan) throw new Error(`Plano desconhecido: "${planId}". Planos: ${plans.all.map((p) => p.id).join(", ")}`);
  if (days !== undefined && (!Number.isFinite(days) || days <= 0)) throw new Error("--days precisa ser um número positivo");
  const expiresAt = planId === FREE_PLAN_ID || days === undefined ? null : new Date(now.getTime() + days * 86_400_000).toISOString();
  if (!db.setPlan(email.trim().toLowerCase(), planId, expiresAt)) throw new Error(`Não há conta com o e-mail ${email}`);
  return { expiresAt };
}
