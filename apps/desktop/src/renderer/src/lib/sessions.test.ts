import { describe, expect, it } from "vitest";
import { ago, sessionAt, sessionStatus, visibleSessions } from "./sessions";

describe("sessionStatus", () => {
  it("precisa de você quando a run da conversa espera uma aprovação", () => {
    expect(sessionStatus({ id: "a", busy: true }, [{ conversationId: "a", waiting: 1 }])).toBe("waiting");
  });
  it("trabalhando com a run em andamento ou a conversa ocupada", () => {
    expect(sessionStatus({ id: "a", busy: false }, [{ conversationId: "a", waiting: 0 }])).toBe("working");
    expect(sessionStatus({ id: "a", busy: true }, [])).toBe("working");
  });
  it("pronta quando nada roda; runs de outras conversas não contam", () => {
    expect(sessionStatus({ id: "a", busy: false }, [{ conversationId: "b", waiting: 2 }])).toBe("ready");
  });
});

describe("visibleSessions", () => {
  const c = (id: string, state: "active" | "integrated" | "discarded", updatedAt: string) => ({ id, state, updatedAt });
  it("só as ativas, as mais recentes primeiro, até o limite", () => {
    const list = [c("a", "active", "2026-01-01"), c("b", "integrated", "2026-01-05"), c("c", "active", "2026-01-03"), c("d", "active", "2026-01-02")];
    expect(visibleSessions(list).map((x) => x.id)).toEqual(["c", "d", "a"]);
    expect(visibleSessions(list, 2).map((x) => x.id)).toEqual(["c", "d"]);
  });
});

describe("ago", () => {
  const now = Date.parse("2026-12-06T12:00:00Z");
  it("diz o tempo em minutos, horas e dias", () => {
    expect(ago("2026-12-06T11:59:30Z", now)).toBe("agora");
    expect(ago("2026-12-06T11:55:00Z", now)).toBe("5 min");
    expect(ago("2026-12-06T09:00:00Z", now)).toBe("3 h");
    expect(ago("2026-12-04T12:00:00Z", now)).toBe("2 d");
    expect(ago("não é data", now)).toBe("agora");
  });
});

describe("sessionAt", () => {
  it("conta na ordem da barra, atravessando os projetos", () => {
    const groups = [["a", "b"], [], ["c"]];
    expect(sessionAt(groups, 1)).toBe("a");
    expect(sessionAt(groups, 3)).toBe("c");
    expect(sessionAt(groups, 4)).toBeUndefined();
    expect(sessionAt(groups, 0)).toBeUndefined();
  });
});
