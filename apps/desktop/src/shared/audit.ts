import type { LessonSource } from "./lessons";

// Registro do que acontece fora das execuções (PR, juntar/descartar, lições, memória, terminal). Fica no banco;
// `repo` diz de que pasta é (é por ela que se sabe o projeto).

interface Base {
  id: string;
  at: string;
  repo?: string;
}

/** O que fica no registro de ações. */
export type AuditEntry = Base &
  (
    | { kind: "pr"; url: string; title: string; branch: string; base: string }
    | { kind: "lesson"; agent: string; text: string; source: LessonSource; runId?: string }
    | { kind: "memory"; project: string; how: "mapped" | "edited" }
    | { kind: "chat.integrated" | "chat.discarded"; title: string; branch: string; into?: string }
    | { kind: "chat.undone"; title: string; runId: string; restored: number; kept: number }
    | { kind: "chat.commit"; title: string; branch: string; message: string }
    | { kind: "project.checks"; name: string; checks: string[] }
    | { kind: "project.work"; name: string; work: Record<string, unknown> }
    | { kind: "project.connectors"; name: string; connectors: string[] }
    | { kind: "terminal"; command: string }
    | { kind: "editor.installed"; version: string }
    | { kind: "editor.pack"; pack: string; extensions: string[] }
    | { kind: "review.published"; url: string; comments: number }
  );
