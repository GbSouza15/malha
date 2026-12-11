import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { auditsFrom, checkDownload, checkSource, safeRelPath, SkillRegistry, skillDescription, skillId, skillName } from "./skills";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "malha-skills-test-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const MD = "---\nname: pw\ndescription: \"Testa no navegador\"\n---\n# pw";

/** Um skills.sh falso: responde por endereço. */
function fakeFetch(routes: Record<string, unknown>, calls: string[] = []) {
  return async (url: string) => {
    calls.push(url);
    const key = Object.keys(routes).find((k) => url.includes(k));
    if (!key) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => routes[key] };
  };
}

describe("caminhos e nomes vindos de fora", () => {
  it("aceita caminhos relativos comuns e recusa os que escapam da pasta ou o Windows não aceita", () => {
    expect(safeRelPath("SKILL.md")).toBe("SKILL.md");
    expect(safeRelPath("references\\guia.md")).toBe("references/guia.md");
    for (const bad of ["../x", "a/../../x", "/etc/passwd", "C:/Windows/x", "C:x", "a//b", ".git/config", "a/CON", "nul.txt", "a/b.", "", 3, null]) expect(safeRelPath(bad)).toBeNull();
  });

  it("origem é dono/repositório e o nome não tem barras", () => {
    expect(checkSource("microsoft/playwright-cli", "playwright-cli")).toEqual({ source: "microsoft/playwright-cli", slug: "playwright-cli" });
    expect(() => checkSource("../x", "a")).toThrow(/origem/);
    expect(() => checkSource("a/b/c", "a")).toThrow(/origem/);
    expect(() => checkSource("a/b", "../c")).toThrow(/nome/);
    expect(() => checkSource("a/b", "c/d")).toThrow(/nome/);
  });

  it("o id da pasta é simples e não repete", () => {
    expect(skillId("Playwright CLI", () => false)).toBe("playwright-cli");
    expect(skillId("plugin:web", () => false)).toBe("web");
    expect(skillId("web", (x) => x === "web")).toBe("web-2");
  });

  it("lê o nome e a descrição do cabeçalho do SKILL.md", () => {
    expect(skillName(MD)).toBe("pw");
    expect(skillName("---\nname: Nome Com Espaço\n---")).toBeNull();
    expect(skillDescription(MD)).toBe("Testa no navegador");
    expect(skillDescription("# sem cabeçalho")).toBe("");
    expect(skillDescription("---\nname: x\ndescription: >-\n  Confere as regras\n  do Firebase.\nlicense: MIT\n---\n# x")).toBe("Confere as regras do Firebase.");
    expect(skillDescription("---\ndescription: |\n  Uma linha.\n---\n")).toBe("Uma linha.");
    const long = skillDescription(`---\ndescription: ${"palavra ".repeat(80)}fim\n---\n`);
    expect(long.length).toBeLessThanOrEqual(400);
    expect(long).toMatch(/palavra…$/);
  });
});

describe("auditorias", () => {
  it("marca risco médio ou maior e alertas; sem resposta fica sem risco", () => {
    const a = auditsFrom({ pw: { socket: { risk: "safe", alerts: 2 }, snyk: { risk: "LOW" }, ath: { risk: "high" } } }, "pw");
    expect(a).toEqual([
      { provider: "Socket", risk: "safe", flagged: true },
      { provider: "Snyk", risk: "low", flagged: false },
      { provider: "Gen Agent Trust Hub", risk: "high", flagged: true },
    ]);
    expect(auditsFrom(null, "pw").every((x) => x.risk === null && !x.flagged)).toBe(true);
  });
});

describe("download", () => {
  it("recusa caminhos perigosos, repetidos e skills sem SKILL.md", () => {
    expect(() => checkDownload({ files: [{ path: "../x", contents: "" }] })).toThrow(/caminho/);
    expect(() => checkDownload({ files: [{ path: "a.md", contents: "" }] })).toThrow(/SKILL.md/);
    expect(() => checkDownload({ files: [{ path: "SKILL.md", contents: "" }, { path: "skill.md", contents: "" }] })).toThrow(/repetido/);
    expect(() => checkDownload({ files: "x" })).toThrow();
    expect(checkDownload({ hash: "h", files: [{ path: "SKILL.md", contents: MD }] }).hash).toBe("h");
  });
});

describe("SkillRegistry", () => {
  const routes = {
    "/api/search": { skills: [{ source: "microsoft/playwright-cli", skillId: "playwright-cli", name: "playwright-cli", installs: 9 }, { source: "../mau", skillId: "x", name: "x" }] },
    "/api/download/microsoft/playwright-cli/playwright-cli": { hash: "h1", files: [{ path: "SKILL.md", contents: MD }, { path: "scripts/run.sh", contents: "echo" }] },
    "/tele/audit": { "playwright-cli": { socket: { risk: "safe" } } },
  };

  it("busca só devolve resultados com origem e nome válidos", async () => {
    const r = new SkillRegistry(tmp(), fakeFetch(routes));
    expect(await r.search("pw")).toEqual([{ source: "microsoft/playwright-cli", slug: "playwright-cli", name: "playwright-cli", installs: 9 }]);
    expect(await r.search("p")).toEqual([]);
  });

  it("mostra antes sem gravar nada; scripts aparecem marcados", async () => {
    const dir = tmp();
    const p = await new SkillRegistry(dir, fakeFetch(routes)).preview("microsoft/playwright-cli", "playwright-cli");
    expect(p.description).toBe("Testa no navegador");
    expect(p.files.find((f) => f.path === "scripts/run.sh")?.script).toBe(true);
    expect(p.audits[0]).toEqual({ provider: "Socket", risk: "safe", flagged: false });
    expect(existsSync(join(dir, "skills"))).toBe(false);
  });

  it("instala como plugin local só se for a mesma que a pessoa viu, e entrega a quem usa", async () => {
    const dir = tmp();
    const r = new SkillRegistry(dir, fakeFetch(routes));
    await expect(r.install("microsoft/playwright-cli", "playwright-cli", "outro", [])).rejects.toThrow(/mudou/);
    const s = await r.install("microsoft/playwright-cli", "playwright-cli", "h1", ["time", "agente-1", "../x"]);
    expect(s.usedBy).toEqual(["time", "agente-1"]);
    const root = join(dir, "skills", "pw");
    expect(JSON.parse(readFileSync(join(root, ".claude-plugin", "plugin.json"), "utf8")).name).toBe("malha-pw");
    expect(readFileSync(join(root, "skills", "pw", "SKILL.md"), "utf8")).toBe(MD);
    expect(existsSync(join(root, "skills", "pw", "scripts", "run.sh"))).toBe(true);

    expect(r.pluginDirs(undefined)).toEqual([root]);
    expect(r.pluginDirs("agente-1")).toEqual([root]);
    expect(r.pluginDirs("agente-2")).toEqual([]);

    // A lista sobrevive a reabrir o app
    const again = new SkillRegistry(dir, fakeFetch(routes));
    expect(again.list().map((x) => x.id)).toEqual(["pw"]);
    again.forgetAgent("agente-1");
    expect(again.setUsedBy("pw", []).usedBy).toEqual([]);
    expect(again.pluginDirs(undefined)).toEqual([]);
    again.remove("pw");
    expect(existsSync(root)).toBe(false);
    expect(again.list()).toEqual([]);
  });
});
