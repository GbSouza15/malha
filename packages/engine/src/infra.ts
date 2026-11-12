import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

// Arquivos de infraestrutura (Dockerfile, docker-compose, Terraform) e regras embutidas para quando
// não há Trivy nem Checkov instalados. As regras pegam os erros mais comuns; não substituem um scanner.

const SKIP_DIRS = new Set([".git", "node_modules", ".venv", "venv", "dist", "build", "out", "target", ".terraform"]);

export interface InfraFiles {
  dockerfiles: string[];
  compose: string[];
  terraform: string[];
}

export function findInfraFiles(cwd: string): InfraFiles {
  const files: InfraFiles = { dockerfiles: [], compose: [], terraform: [] };
  const walk = (dir: string, depth: number) => {
    if (depth > 5) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(full, depth + 1);
        continue;
      }
      const rel = relative(cwd, full).replaceAll("\\", "/");
      if (/^Dockerfile(?:\..+)?$|\.Dockerfile$/i.test(e.name)) files.dockerfiles.push(rel);
      else if (/^(?:docker-)?compose(?:\.[\w-]+)?\.ya?ml$/i.test(e.name)) files.compose.push(rel);
      else if (/\.tf$/i.test(e.name)) files.terraform.push(rel);
    }
  };
  walk(cwd, 0);
  return files;
}

export const hasInfra = (f: InfraFiles) => f.dockerfiles.length + f.compose.length + f.terraform.length > 0;

const read = (cwd: string, rel: string) => {
  try {
    return readFileSync(join(cwd, rel), "utf8");
  } catch {
    return "";
  }
};

/** Achados das regras embutidas: "Dockerfile:1: imagem sem versão fixa (node:latest)". */
export function builtinInfraFindings(cwd: string, files: InfraFiles): string[] {
  const out: string[] = [];
  for (const rel of files.dockerfiles) {
    const lines = read(cwd, rel).split(/\r?\n/);
    let hasUser = false;
    for (const [i, raw] of lines.entries()) {
      const line = raw.trim();
      const at = `${rel}:${i + 1}`;
      const from = /^FROM\s+(?:--platform=\S+\s+)?(\S+)/i.exec(line);
      if (from) {
        const image = from[1]!;
        hasUser = false; // cada estágio começa como root
        const tag = image.includes("@") ? "digest" : image.split("/").at(-1)!.split(":")[1];
        if (image.toLowerCase() !== "scratch" && !image.startsWith("$") && (!tag || tag === "latest")) {
          out.push(`${at}: imagem sem versão fixa (${image}); o build muda sem você saber`);
        }
      }
      if (/^USER\s+(?!root\b|0\b)\S+/i.test(line)) hasUser = true;
      if (/^ADD\s+https?:\/\//i.test(line)) out.push(`${at}: ADD baixando da internet sem conferir o arquivo`);
      if (/curl[^|]*\|\s*(?:ba)?sh|wget[^|]*\|\s*(?:ba)?sh/i.test(line)) out.push(`${at}: script da internet executado direto (curl | sh)`);
      if (/^(?:ENV|ARG)\s+\S*(?:PASSWORD|SECRET|TOKEN|API_KEY|APIKEY)\S*\s*=?\s*\S+/i.test(line)) {
        out.push(`${at}: segredo gravado na imagem (${line.split(/[\s=]/)[1]})`);
      }
    }
    if (lines.some((l) => /^FROM\s/i.test(l.trim())) && !hasUser) out.push(`${rel}: o container roda como root (falta USER)`);
  }
  for (const rel of files.compose) {
    for (const [i, line] of read(cwd, rel).split(/\r?\n/).entries()) {
      if (/^\s*privileged:\s*true\b/i.test(line)) out.push(`${rel}:${i + 1}: container privilegiado (acesso total à máquina)`);
      if (/docker\.sock/.test(line)) out.push(`${rel}:${i + 1}: socket do Docker montado no container`);
    }
  }
  for (const rel of files.terraform) {
    for (const [i, line] of read(cwd, rel).split(/\r?\n/).entries()) {
      if (/"0\.0\.0\.0\/0"/.test(line)) out.push(`${rel}:${i + 1}: acesso liberado para a internet inteira (0.0.0.0/0)`);
      if (/acl\s*=\s*"public-read(?:-write)?"/.test(line)) out.push(`${rel}:${i + 1}: bucket público`);
      if (/encrypted\s*=\s*false/.test(line)) out.push(`${rel}:${i + 1}: armazenamento sem criptografia`);
    }
  }
  return out;
}

/** Quantos problemas o Trivy (`trivy config --format json`) ou o Checkov (`-o json`) encontraram. */
export function parseInfraJson(tool: "trivy" | "checkov", text: string): { count: number; items: string[] } | null {
  const start = text.search(/[[{]/);
  if (start < 0) return null;
  let json: unknown;
  try {
    json = JSON.parse(text.slice(start));
  } catch {
    return null;
  }
  const items: string[] = [];
  if (tool === "trivy") {
    const results = (json as { Results?: Array<{ Target?: string; Misconfigurations?: Array<{ ID?: string; Title?: string; Status?: string }> }> }).Results ?? [];
    for (const r of results) {
      for (const m of r.Misconfigurations ?? []) {
        if (m.Status && m.Status !== "FAIL") continue;
        items.push(`${r.Target ?? "?"}: ${m.ID ?? ""} ${m.Title ?? ""}`.trim());
      }
    }
    return { count: items.length, items };
  }
  const reports = Array.isArray(json) ? json : [json];
  for (const rep of reports as Array<{ results?: { failed_checks?: Array<{ check_id?: string; check_name?: string; file_path?: string; file_line_range?: number[] }> } }>) {
    for (const f of rep.results?.failed_checks ?? []) {
      items.push(`${(f.file_path ?? "?").replace(/^\//, "")}:${f.file_line_range?.[0] ?? "?"}: ${f.check_id ?? ""} ${f.check_name ?? ""}`.trim());
    }
  }
  return { count: items.length, items };
}
