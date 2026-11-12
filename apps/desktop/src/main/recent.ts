import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { RecentPipeline } from "../shared/api";

const MAX_ENTRIES = 50;

/** Caminho para comparar: no Windows o sistema de arquivos não diferencia maiúsculas. */
const key = (p: string) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p));

/** Nome do pipeline guardado no JSON; o nome do arquivo quando não dá para ler. */
export function pipelineName(text: string, fallback: string): string {
  try {
    const name = (JSON.parse(text) as { name?: unknown }).name;
    if (typeof name === "string" && name.trim()) return name.trim();
  } catch {
    /* arquivo inválido: fica o nome do arquivo */
  }
  return fallback.replace(/\.json$/i, "");
}

/**
 * Pipelines que o usuário abriu ou salvou, para a lista da barra lateral. Só guarda caminhos e nomes:
 * o arquivo continua onde o usuário o pôs. A ordem é a da primeira vez (salvar de novo não reordena).
 */
export class RecentPipelines {
  constructor(private readonly file: string) {}

  private read(): RecentPipeline[] {
    try {
      const raw: unknown = JSON.parse(readFileSync(this.file, "utf8"));
      if (!Array.isArray(raw)) return [];
      return raw.filter(
        (e): e is RecentPipeline =>
          !!e && typeof e.path === "string" && typeof e.name === "string" && typeof e.savedAt === "string",
      );
    } catch {
      return [];
    }
  }

  private write(entries: RecentPipeline[]): void {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(entries, null, 2), "utf8");
  }

  /** Só os que ainda existem no disco (arquivo apagado ou movido some da lista sem apagar o registro). */
  list(): RecentPipeline[] {
    return this.read().filter((e) => existsSync(e.path));
  }

  has(path: string): boolean {
    const k = key(path);
    return this.read().some((e) => key(e.path) === k);
  }

  add(path: string, name: string, now = new Date()): void {
    const entries = this.read();
    const k = key(path);
    const found = entries.find((e) => key(e.path) === k);
    if (found) Object.assign(found, { name, savedAt: now.toISOString() });
    else entries.unshift({ path: resolve(path), name, savedAt: now.toISOString() });
    this.write(entries.slice(0, MAX_ENTRIES));
  }

  /** Liga (ou desliga) o pipeline a um projeto. */
  assign(path: string, projectId: string | null): void {
    const k = key(path);
    const entries = this.read();
    const found = entries.find((e) => key(e.path) === k);
    if (!found) return;
    if (projectId) found.projectId = projectId;
    else delete found.projectId;
    this.write(entries);
  }

  /** Tira da lista; o arquivo não é apagado. */
  remove(path: string): void {
    const k = key(path);
    this.write(this.read().filter((e) => key(e.path) !== k));
  }
}
