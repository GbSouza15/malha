import { describe, expect, it } from "vitest";
import { fallbackList, toModelList } from "./models";

describe("toModelList", () => {
  it("tira a linha default, usa o nome dela para o padrão e traduz as descrições conhecidas", () => {
    const list = toModelList(
      [
        { value: "default", displayName: "Default (recommended)", description: "Sonnet 5.5 · Efficient for routine tasks" },
        { value: "opus", displayName: "Opus 5.5", description: "Best for everyday, complex tasks" },
        { value: "claude-x", displayName: "X", description: "Something new" },
      ],
      "claude-code",
    );
    expect(list.defaultName).toBe("Sonnet 5.5");
    expect(list.models).toEqual([
      { value: "opus", name: "Opus 5.5", description: "Para tarefas complexas do dia a dia" },
      { value: "claude-x", name: "X", description: "Something new" },
    ]);
  });

  it("sem linha default, não inventa o nome do padrão", () => {
    expect(toModelList([{ value: "haiku", displayName: "Haiku", description: "" }], "api").defaultName).toBeNull();
  });
});

describe("fallbackList", () => {
  it("oferece os apelidos e explica o motivo", () => {
    const list = fallbackList("sem claude");
    expect(list.source).toBe("fallback");
    expect(list.models.map((m) => m.value)).toEqual(["opus", "sonnet", "haiku"]);
    expect(list.note).toBe("sem claude");
  });
});
