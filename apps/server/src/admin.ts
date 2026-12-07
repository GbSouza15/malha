import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "./db.js";

// Comandos de manutenção do servidor (rodam pela linha de comando, veja main.ts).

export const BACKUP_PREFIX = "malha-server-";

/** Copia o banco para `dir` com data e hora no nome e apaga as cópias mais velhas, ficando com as `keep` mais novas. */
export function backup(db: Db, dir: string, keep = 14, now = new Date()): { file: string; removed: string[] } {
  if (!Number.isInteger(keep) || keep < 1) throw new Error("--keep precisa ser um número inteiro a partir de 1");
  mkdirSync(dir, { recursive: true });
  const stamp = now.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const file = join(dir, `${BACKUP_PREFIX}${stamp}.db`);
  if (existsSync(file)) throw new Error(`${file} já existe`);
  db.backupTo(file);
  const all = readdirSync(dir)
    .filter((f) => f.startsWith(BACKUP_PREFIX) && f.endsWith(".db"))
    .sort();
  const removed = all.slice(0, Math.max(0, all.length - keep));
  for (const f of removed) rmSync(join(dir, f));
  return { file, removed };
}
