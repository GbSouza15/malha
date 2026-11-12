import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { __EN, __setLocaleForTests, t } from "./i18n";

const SRC = join(__dirname, "..");

/** Todos os `t("…")` com texto literal nos arquivos da interface. */
function calls(): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        if (name !== "locales" && name !== "assets") walk(full);
        continue;
      }
      if (!/\.(ts|tsx)$/.test(name) || name.endsWith(".test.ts") || name === "i18n.ts") continue;
      const src = readFileSync(full, "utf8");
      // t("…") e t('…'); textos com aspas escapadas também
      for (const m of src.matchAll(/\bt\(\s*(["'])((?:\\.|(?!\1).)*)\1/g)) {
        const text = m[2]!.replace(/\\(.)/g, (_x, ch: string) => (ch === "n" ? "\n" : ch));
        out.push({ file: full.slice(SRC.length + 1), text });
      }
    }
  };
  walk(SRC);
  return out;
}

afterEach(() => __setLocaleForTests("pt-BR"));

describe("idiomas", () => {
  it("em português devolve o próprio texto e preenche as variáveis", () => {
    expect(t("Plano {name}", { name: "Max" })).toBe("Plano Max");
  });

  it("em inglês usa o dicionário, mantendo as variáveis", () => {
    __setLocaleForTests("en");
    const [pt, en] = Object.entries(__EN)[0]!;
    expect(t(pt)).toBe(en.replace(/\{(\w+)\}/g, "{$1}"));
    expect(t("texto que não existe no dicionário")).toBe("texto que não existe no dicionário");
  });

  it("todo texto da interface tem tradução para o inglês, com as mesmas variáveis", () => {
    const missing: string[] = [];
    const badVars: string[] = [];
    for (const c of calls()) {
      const en = __EN[c.text];
      if (en === undefined) missing.push(`${c.file}: ${c.text}`);
      else {
        const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
        if (vars(en) !== vars(c.text)) badVars.push(`${c.file}: ${c.text} → ${en}`);
      }
    }
    expect(missing, "sem tradução").toEqual([]);
    expect(badVars, "variáveis diferentes").toEqual([]);
  });
});
