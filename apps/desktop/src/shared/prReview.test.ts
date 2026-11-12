import { describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import type { Review } from "@malha/engine/types";
import { hunkAnchor, parseAgentReview, parsePullRequests, placeComment, prReviewGraph, prReviewTask, reviewPayload } from "./prReview";

const review: Review = {
  base: "a",
  head: "b",
  commits: {},
  files: [
    {
      path: "src/upload.ts",
      status: "modified",
      binary: false,
      additions: 2,
      deletions: 1,
      commits: [],
      rawHeader: [],
      hunks: [
        {
          header: "@@ -10,3 +10,4 @@",
          oldStart: 10,
          oldLines: 3,
          newStart: 10,
          newLines: 4,
          commits: [],
          raw: [],
          lines: [
            { kind: "ctx", old: 10, new: 10, text: "a" },
            { kind: "del", old: 11, text: "b" },
            { kind: "add", new: 11, text: "B" },
            { kind: "add", new: 12, text: "C" },
            { kind: "ctx", old: 12, new: 13, text: "d" },
          ],
        },
      ],
    },
  ],
};

describe("revisar PRs dos outros", () => {
  it("lê os PRs do gh", () => {
    const prs = parsePullRequests(JSON.stringify([{ number: 9, title: "Upload", headRefName: "feat/upload", baseRefName: "main", author: { login: "ana" }, isDraft: false, additions: 30, deletions: 2, url: "u" }, { number: 1 }]));
    expect(prs).toHaveLength(1);
    expect(prs[0]).toMatchObject({ number: 9, author: "ana", head: "feat/upload", base: "main", additions: 30 });
  });

  it("o revisor só lê e devolve no formato fixo; o pedido leva o diff", () => {
    const g = parseGraph(prReviewGraph({ model: "haiku" }));
    expect(g.nodes[0]).toMatchObject({ allowedTools: ["Read", "Glob", "Grep"], permissionMode: "dontAsk", model: "haiku" });
    expect((g.nodes[0] as { outputSchema?: { required?: string[] } }).outputSchema?.required).toEqual(["resumo", "veredito", "comentarios"]);
    const task = prReviewTask({ number: 9, title: "Upload", body: "", url: "", author: "ana", head: "feat", base: "main", draft: false, updatedAt: "", additions: 0, deletions: 0 }, "+linha nova");
    expect(task).toContain("#9 de @ana");
    expect(task).toContain("+linha nova");
  });

  it("confere a saída do agente", () => {
    const r = parseAgentReview({ resumo: "Bom, mas falta tratar erro.", veredito: "mudancas", comentarios: [{ arquivo: "./src/upload.ts", linha: 12, gravidade: "alta", texto: "Sem tratamento de erro" }, { arquivo: "x", linha: "abc", texto: "y" }] });
    expect(r).toEqual({ summary: "Bom, mas falta tratar erro.", verdict: "mudancas", comments: [{ path: "src/upload.ts", line: 12, severity: "alta", text: "Sem tratamento de erro" }] });
    expect(parseAgentReview(null)).toBeNull();
  });

  it("só comenta em linhas do diff (nova à direita, removida à esquerda)", () => {
    expect(placeComment(review, "src/upload.ts", 12)).toEqual({ line: 12, side: "RIGHT", hunk: 0 });
    expect(placeComment(review, "src/upload.ts", 11)).toEqual({ line: 11, side: "RIGHT", hunk: 0 });
    expect(placeComment(review, "src/upload.ts", 99)).toBeNull();
    expect(placeComment(review, "outro.ts", 1)).toBeNull();
    expect(hunkAnchor(review.files[0]!.hunks[0]!)).toEqual({ line: 12, side: "RIGHT" });
  });

  it("monta a revisão para o GitHub", () => {
    expect(reviewPayload("APPROVE", "", [])).toEqual({ event: "APPROVE", body: "", comments: [] });
    expect(() => reviewPayload("COMMENT", " ", [])).toThrow();
    expect(() => reviewPayload("REQUEST_CHANGES", "", [{ path: "a", line: 1, side: "RIGHT", body: "x" }])).toThrow();
    expect(reviewPayload("COMMENT", "Geral", [], ["upload.ts:99 — fora do diff"]).body).toBe("Geral\n\n---\n- upload.ts:99 — fora do diff");
  });
});
