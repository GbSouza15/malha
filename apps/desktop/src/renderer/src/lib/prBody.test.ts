import { describe, expect, it } from "vitest";
import type { ReviewData } from "../../../shared/api";
import { prBody } from "./prBody";

describe("texto do pull request", () => {
  it("resume, diz quem fez cada arquivo (agentes e pessoas) e lista os arquivos", () => {
    const data = {
      branch: "feature",
      against: "main",
      editable: false,
      source: { kind: "branches", repo: "x", target: "main", source: "feature" },
      review: {
        base: "a",
        head: "b",
        commits: {
          c1: { sha: "c1", date: "2026-11-12T10:00:00Z", subject: "malha: dev", author: { kind: "agent", name: "Dev", step: "dev" } },
          c2: { sha: "c2", date: "2026-11-12T11:00:00Z", subject: "docs", author: { kind: "person", name: "Ana", email: "ana@x", you: false } },
        },
        files: [
          { path: "src/a.ts", status: "modified", binary: false, additions: 3, deletions: 1, hunks: [], commits: ["c1"], rawHeader: [] },
          { path: "README.md", oldPath: "LEIA.md", status: "renamed", binary: false, additions: 2, deletions: 0, hunks: [], commits: ["c2"], rawHeader: [] },
        ],
      },
    } as unknown as ReviewData;
    const body = prBody(data);
    expect(body).toContain("2 arquivo(s) alterado(s), +5 −1.");
    expect(body).toContain("- Dev (agente, etapa dev): `src/a.ts`");
    expect(body).toContain("- Ana: `README.md`");
    expect(body).toContain("- `LEIA.md → README.md` (+2 −0)");
  });
});
