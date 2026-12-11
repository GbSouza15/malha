import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { InstalledSkill, SkillAudit, SkillFileInfo, SkillPreview, SkillSearchHit } from "../shared/api";

// Skills do skills.sh: pastas com um SKILL.md (e às vezes exemplos e scripts) que o agente abre quando o pedido combina.
// Ficam numa pasta do Malha, fora do repositório: cada uma vira um plugin local que só os agentes ligados a ela carregam
// (os agentes continuam sem ler a configuração do repositório nem a pessoal do Claude Code).
//
// O skills.sh não exige conta para buscar, baixar e ver as auditorias: são os mesmos endereços que o CLI oficial
// (`npx skills`) usa. Antes de instalar, a pessoa vê os arquivos e as auditorias; a instalação só grava se o que
// chegou for o mesmo que ela viu (o `hash`).

const SKILLS_SH = "https://skills.sh";
const AUDIT_URL = "https://www.skills.sh/tele/audit";
/** Quem usa: a IA da conversa (quando não é um agente salvo) ou o id de um agente salvo. */
export const SKILL_TEAM = "time";

const MAX_FILES = 200;
const MAX_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
/** Extensões que rodam alguma coisa: aparecem marcadas antes de instalar. */
const SCRIPT_EXT = /\.(sh|bash|zsh|ps1|psm1|bat|cmd|py|js|mjs|cjs|ts|rb|pl|exe|dll)$/i;
const RISKY = new Set(["medium", "high", "critical"]);
const PROVIDERS = [
  { key: "socket", label: "Socket" },
  { key: "snyk", label: "Snyk" },
  { key: "ath", label: "Gen Agent Trust Hub" },
] as const;

const SOURCE_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const SLUG_RE = /^[A-Za-z0-9_.:-]{1,120}$/;

const okSource = (v: unknown): v is string => typeof v === "string" && SOURCE_RE.test(v) && !v.split("/").some((x) => x === "." || x === "..");
const okSlug = (v: unknown): v is string => typeof v === "string" && SLUG_RE.test(v) && !v.includes("..");
const validSource = (source: unknown, slug: unknown) => okSource(source) && okSlug(slug);

export function checkSource(source: unknown, slug: unknown): { source: string; slug: string } {
  if (!okSource(source)) throw new Error("origem da skill inválida");
  if (!okSlug(slug)) throw new Error("nome da skill inválido");
  return { source, slug };
}

/**
 * Um caminho de arquivo que veio de fora vira um caminho seguro dentro da pasta da skill, ou null: nada de absoluto,
 * de unidade (C:), de "..", de pasta escondida do git nem de caracteres que o Windows não aceita.
 */
export function safeRelPath(p: unknown): string | null {
  if (typeof p !== "string" || !p || p.length > 240) return null;
  const parts = p.replace(/\\/g, "/").split("/");
  if (parts.some((x) => !x || x === "." || x === ".." || x === ".git" || /[<>:"|?*\u0000-\u001f]/.test(x) || /[. ]$/.test(x))) return null;
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(parts.at(-1)!)) return null;
  return parts.join("/");
}

/** O nome da pasta (e do plugin): minúsculas, números e hífen. */
export function skillId(slug: string, taken: (id: string) => boolean): string {
  const base =
    slug
      .split(":")
      .pop()!
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "skill";
  let id = base;
  for (let i = 2; taken(id); i++) id = `${base}-${i}`;
  return id;
}

/** `name:` do cabeçalho do SKILL.md, se for um nome simples (vira o nome da pasta, que é o nome da skill). */
export function skillName(md: string): string | null {
  const name = /^name:\s*["']?([a-z0-9][a-z0-9-]{0,59})["']?\s*$/m.exec(frontmatter(md))?.[1];
  return name ?? null;
}

/**
 * `description:` do cabeçalho do SKILL.md, numa linha só (aspas tiradas). Também aceita o texto em bloco do YAML
 * (`description: >-` ou `|`, com as linhas seguintes recuadas): as linhas viram uma frase.
 */
const DESC_MAX = 400;
const cutDescription = (s: string) => (s.length > DESC_MAX ? `${s.slice(0, DESC_MAX - 1).replace(/\s+\S*$/, "")}…` : s);

export function skillDescription(md: string): string {
  const m = /^description:[ \t]*(.*)$/m.exec(frontmatter(md));
  const first = m?.[1]?.trim() ?? "";
  if (/^[>|][+-]?$/.test(first)) {
    const after = frontmatter(md).slice(m!.index + m![0].length).split(/\r?\n/).slice(1);
    const block: string[] = [];
    for (const l of after) {
      if (l.trim() && !/^\s/.test(l)) break;
      block.push(l.trim());
    }
    return cutDescription(block.join(" ").replace(/\s+/g, " ").trim());
  }
  return cutDescription(first.replace(/^(["'])(.*)\1$/, "$2"));
}

/** O que cada auditoria disse. `flagged`: risco médio ou maior, ou algum alerta. Sem resposta: `risk` null. */
export function auditsFrom(raw: unknown, slug: string): SkillAudit[] {
  const mine = (raw && typeof raw === "object" ? (raw as Record<string, unknown>)[slug] : undefined) as Record<string, { risk?: unknown; alerts?: unknown }> | undefined;
  return PROVIDERS.map(({ key, label }) => {
    const a = mine?.[key];
    const risk = typeof a?.risk === "string" ? a.risk.toLowerCase() : null;
    const alerts = typeof a?.alerts === "number" ? a.alerts : 0;
    return { provider: label, risk, flagged: (risk !== null && RISKY.has(risk)) || alerts > 0 };
  });
}

export const fileInfo = (path: string, contents: string): SkillFileInfo => ({ path, size: Buffer.byteLength(contents, "utf8"), script: SCRIPT_EXT.test(path) });

interface Downloaded {
  hash: string;
  files: Array<{ path: string; contents: string }>;
}

/** Os arquivos baixados, conferidos: caminhos seguros, sem repetir, com limite de quantidade e tamanho, e com SKILL.md. */
export function checkDownload(raw: unknown): Downloaded {
  const r = raw as { hash?: unknown; files?: unknown } | null;
  if (!r || !Array.isArray(r.files)) throw new Error("o skills.sh não mandou os arquivos da skill");
  if (r.files.length > MAX_FILES) throw new Error(`a skill tem arquivos demais (${r.files.length}; o limite é ${MAX_FILES})`);
  const seen = new Set<string>();
  let bytes = 0;
  const files = r.files.map((f: { path?: unknown; contents?: unknown }) => {
    const path = safeRelPath(f?.path);
    if (!path || typeof f.contents !== "string") throw new Error(`arquivo com caminho inválido na skill: ${String(f?.path).slice(0, 80)}`);
    const key = path.toLowerCase();
    if (seen.has(key)) throw new Error(`arquivo repetido na skill: ${path}`);
    seen.add(key);
    bytes += Buffer.byteLength(f.contents, "utf8");
    return { path, contents: f.contents };
  });
  if (bytes > MAX_BYTES) throw new Error("a skill é grande demais (mais de 4 MB)");
  if (!files.some((f) => f.path.toLowerCase() === "skill.md")) throw new Error("a skill não tem SKILL.md na raiz");
  const hash = typeof r.hash === "string" && r.hash ? r.hash : createHash("sha256").update(JSON.stringify(files)).digest("hex");
  return { hash, files };
}

type Fetch = (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

async function getJson(fetchFn: Fetch, url: string): Promise<unknown> {
  let res;
  try {
    res = await fetchFn(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { "user-agent": "malha-desktop" } });
  } catch {
    throw new Error("não consegui falar com o skills.sh (sem internet?)");
  }
  if (!res.ok) throw new Error(res.status === 404 ? "o skills.sh não achou esta skill" : `o skills.sh respondeu com erro (${res.status})`);
  return res.json();
}

export class SkillRegistry {
  private readonly root: string;
  private readonly indexFile: string;
  private cache: InstalledSkill[] | null = null;

  constructor(
    userData: string,
    private readonly fetchFn: Fetch = fetch as unknown as Fetch,
  ) {
    this.root = join(userData, "skills");
    this.indexFile = join(this.root, "skills.json");
  }

  list(): InstalledSkill[] {
    if (this.cache) return this.cache;
    try {
      const raw = JSON.parse(readFileSync(this.indexFile, "utf8")) as { skills?: InstalledSkill[] };
      this.cache = Array.isArray(raw.skills) ? raw.skills.filter((s) => typeof s?.id === "string" && existsSync(this.dir(s.id))) : [];
    } catch {
      this.cache = [];
    }
    return this.cache;
  }

  private write(list: InstalledSkill[]) {
    mkdirSync(this.root, { recursive: true });
    const tmp = `${this.indexFile}.tmp`;
    writeFileSync(tmp, JSON.stringify({ skills: list }, null, 1));
    renameSync(tmp, this.indexFile);
    this.cache = list;
  }

  /** A pasta do plugin de uma skill (o id já foi conferido ao instalar). */
  private dir(id: string) {
    return join(this.root, id);
  }

  async search(query: unknown): Promise<SkillSearchHit[]> {
    const q = typeof query === "string" ? query.trim().slice(0, 100) : "";
    if (q.length < 2) return [];
    const raw = (await getJson(this.fetchFn, `${SKILLS_SH}/api/search?${new URLSearchParams({ q })}`)) as { skills?: unknown };
    const list = Array.isArray(raw?.skills) ? raw.skills : [];
    return list
      .map((s: { source?: unknown; skillId?: unknown; name?: unknown; installs?: unknown }) => ({
        source: typeof s.source === "string" ? s.source : "",
        slug: typeof s.skillId === "string" ? s.skillId : "",
        name: typeof s.name === "string" ? s.name.slice(0, 120) : "",
        installs: typeof s.installs === "number" ? s.installs : 0,
      }))
      .filter((s) => validSource(s.source, s.slug) && s.name)
      .slice(0, 25);
  }

  private async download(source: string, slug: string): Promise<Downloaded> {
    const [owner, repo] = source.split("/");
    return checkDownload(await getJson(this.fetchFn, `${SKILLS_SH}/api/download/${encodeURIComponent(owner!)}/${encodeURIComponent(repo!)}/${encodeURIComponent(slug)}`));
  }

  private async audits(source: string, slug: string): Promise<SkillAudit[]> {
    try {
      return auditsFrom(await getJson(this.fetchFn, `${AUDIT_URL}?${new URLSearchParams({ source, skills: slug })}`), slug);
    } catch {
      return auditsFrom(null, slug);
    }
  }

  /** O que viria ao instalar: arquivos, SKILL.md e auditorias. Nada é gravado. */
  async preview(sourceArg: unknown, slugArg: unknown): Promise<SkillPreview> {
    const { source, slug } = checkSource(sourceArg, slugArg);
    const [dl, audits] = await Promise.all([this.download(source, slug), this.audits(source, slug)]);
    const md = dl.files.find((f) => f.path.toLowerCase() === "skill.md")!.contents;
    return { source, slug, name: slug.split(":").pop()!, description: skillDescription(md), hash: dl.hash, skillMd: md.slice(0, 60_000), files: dl.files.map((f) => fileInfo(f.path, f.contents)), audits };
  }

  /** Grava a skill só se ela for a mesma que a pessoa viu (`hash`). Uma já instalada da mesma origem é trocada. */
  async install(sourceArg: unknown, slugArg: unknown, hash: unknown, usedBy: unknown): Promise<InstalledSkill> {
    const { source, slug } = checkSource(sourceArg, slugArg);
    const dl = await this.download(source, slug);
    if (typeof hash !== "string" || dl.hash !== hash) throw new Error("a skill mudou desde que você abriu: veja de novo antes de instalar");
    const list = this.list();
    const before = list.find((s) => s.source === source && s.slug === slug);
    const md = dl.files.find((f) => f.path.toLowerCase() === "skill.md")!.contents;
    // A pasta tem o nome que o SKILL.md declara: é por ele que o agente (e o filtro de skills do runner) a encontra.
    const id = before?.id ?? skillId(skillName(md) ?? slug, (x) => list.some((s) => s.id === x) || existsSync(this.dir(x)));
    // Monta numa pasta nova e só depois troca: uma instalação que falha no meio não deixa a skill pela metade.
    const staging = join(this.root, `.instalando-${id}-${Date.now()}`);
    try {
      mkdirSync(join(staging, ".claude-plugin"), { recursive: true });
      writeFileSync(join(staging, ".claude-plugin", "plugin.json"), JSON.stringify({ name: `malha-${id}`, version: "1.0.0", description: `Skill ${slug} (${source}), instalada pelo Malha` }, null, 1));
      for (const f of dl.files) {
        const target = join(staging, "skills", id, ...f.path.split("/"));
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, f.contents, { flag: "wx" });
      }
      rmSync(this.dir(id), { recursive: true, force: true });
      renameSync(staging, this.dir(id));
    } catch (err) {
      rmSync(staging, { recursive: true, force: true });
      throw err;
    }
    const skill: InstalledSkill = {
      id,
      name: slug.split(":").pop()!,
      source,
      slug,
      description: skillDescription(md),
      hash: dl.hash,
      installedAt: new Date().toISOString(),
      files: dl.files.map((f) => fileInfo(f.path, f.contents)),
      usedBy: cleanUsedBy(usedBy),
    };
    this.write([...list.filter((s) => s.id !== id), skill]);
    return skill;
  }

  remove(id: unknown): void {
    const list = this.list();
    const s = list.find((x) => x.id === id);
    if (!s) return;
    rmSync(this.dir(s.id), { recursive: true, force: true });
    this.write(list.filter((x) => x.id !== s.id));
  }

  setUsedBy(id: unknown, usedBy: unknown): InstalledSkill {
    const list = this.list();
    const s = list.find((x) => x.id === id);
    if (!s) throw new Error("skill não encontrada");
    const next = { ...s, usedBy: cleanUsedBy(usedBy) };
    this.write(list.map((x) => (x.id === s.id ? next : x)));
    return next;
  }

  /** Um agente apagado deixa de aparecer em "quem usa". */
  forgetAgent(agentId: string): void {
    const list = this.list();
    if (!list.some((s) => s.usedBy.includes(agentId))) return;
    this.write(list.map((s) => ({ ...s, usedBy: s.usedBy.filter((x) => x !== agentId) })));
  }

  /** As pastas de plugin das skills que este agente usa (`agentId` de um agente salvo, ou o time do Malha). */
  pluginDirs(agentId: string | undefined): string[] {
    const who = agentId ?? SKILL_TEAM;
    return this.list()
      .filter((s) => s.usedBy.includes(who))
      .map((s) => this.dir(s.id));
  }
}

function cleanUsedBy(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.filter((x): x is string => typeof x === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(x)))];
}

/** O cabeçalho (entre as linhas `---`) do SKILL.md. */
function frontmatter(md: string): string {
  return /^---\r?\n([\s\S]*?)\r?\n---/.exec(md)?.[1] ?? "";
}
