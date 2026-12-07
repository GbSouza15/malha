import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { lastResults, projectChecks, runReceiptChecks } from "./receipt";

const dirs: string[] = [];
const project = (scripts: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), "malha-recibo-"));
  dirs.push(dir);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", version: "1.0.0", scripts }));
  return dir;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("projectChecks", () => {
  it("só oferece o que o projeto tem", () => {
    expect(projectChecks(project({ test: "node -e 0", lint: "node -e 0" }))).toEqual([
      { kind: "lint", command: "npm run lint" },
      { kind: "tests", command: "npm test" },
    ]);
    // O "test" padrão do npm init não testa nada.
    expect(projectChecks(project({ test: 'echo "Error: no test specified" && exit 1' }))).toEqual([]);
  });
});

describe("lastResults", () => {
  it("guarda o resultado mais recente de cada conferência, ignorando as que não terminaram", () => {
    const r = lastResults([
      { durationMs: 1, checks: [{ kind: "tests", command: "npm test", ok: false, before: null, durationMs: 1 }] },
      undefined,
      { durationMs: 1, checks: [{ kind: "tests", command: "npm test", ok: null, before: false, durationMs: 1, skipped: "outro pedido começou" }] },
      { durationMs: 1, checks: [{ kind: "types", command: "tsc", ok: true, before: null, durationMs: 1 }] },
    ]);
    expect(r).toEqual({ tests: false, types: true });
  });
});

describe("runReceiptChecks", () => {
  it("roda o script do projeto e compara com antes", async () => {
    const dir = project({ test: "node -e \"process.exit(1)\"", lint: "node -e 0" });
    const out = await runReceiptChecks(dir, ["lint", "tests"], { tests: true }, new AbortController().signal);
    expect(out.map((c) => [c.kind, c.ok, c.before])).toEqual([
      ["lint", true, null],
      ["tests", false, true],
    ]);
  }, 60_000);

  it("interrompido: não roda nada e diz por quê", async () => {
    const ctl = new AbortController();
    ctl.abort();
    const out = await runReceiptChecks(project({ test: "node -e 0" }), ["tests"], {}, ctl.signal);
    expect(out).toEqual([{ kind: "tests", command: null, ok: null, before: null, durationMs: 0, skipped: "outro pedido começou" }]);
  });
});
