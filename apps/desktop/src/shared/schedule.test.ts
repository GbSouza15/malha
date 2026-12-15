import { describe, expect, it } from "vitest";
import { checkScheduled, isDue, lastDue, nextDue } from "./schedule";

// 15/12/2026 é uma terça.
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m);

describe("horário das tarefas agendadas", () => {
  it("todo dia: a última vez é hoje se já passou, senão ontem; a próxima, a seguinte", () => {
    const w = { kind: "time", repeat: "daily", time: "02:00" } as const;
    expect(lastDue(w, at(15, 9))).toEqual(at(15, 2));
    expect(lastDue(w, at(15, 1))).toEqual(at(14, 2));
    expect(nextDue(w, at(15, 9))).toEqual(at(16, 2));
  });

  it("dias úteis pulam o fim de semana; semanal cai no dia escolhido", () => {
    const util = { kind: "time", repeat: "weekdays", time: "02:00" } as const;
    // Domingo 20/12 às 10h: a última útil foi sexta 18/12; a próxima, segunda 21/12.
    expect(lastDue(util, at(20, 10))).toEqual(at(18, 2));
    expect(nextDue(util, at(20, 10))).toEqual(at(21, 2));
    const sem = { kind: "time", repeat: "weekly", time: "08:30", weekday: 5 } as const;
    expect(nextDue(sem, at(15, 9))).toEqual(at(18, 8, 30));
  });

  it("roda uma vez por horário que passou depois de criada e da última execução (computador desligado: uma vez só)", () => {
    const w = { kind: "time", repeat: "daily", time: "02:00" } as const;
    const created = at(10, 12).toISOString();
    expect(isDue(w, created, null, at(15, 9))).toBe(true);
    // Já rodou hoje depois das 2h: não de novo.
    expect(isDue(w, created, at(15, 2, 1).toISOString(), at(15, 9))).toBe(false);
    // Criada hoje às 3h: o das 2h de hoje não conta.
    expect(isDue(w, at(15, 3).toISOString(), null, at(15, 9))).toBe(false);
    expect(isDue({ kind: "pr" }, created, null, at(15, 9))).toBe(false);
  });
});

describe("o que a tela manda gravar", () => {
  const ok = { name: " Dependências ", projectId: "p1", when: { kind: "time", repeat: "weekly", time: "02:00", weekday: 9 }, steps: [{ member: "dev", text: "atualize" }, { member: "x y", text: "nada" }, { member: "rev", text: "" }], approval: "abrir o PR", graph: {} };
  it("limpa nome, etapas sem quem ou sem o quê, e dia da semana inválido", () => {
    const c = checkScheduled(ok);
    expect(c.name).toBe("Dependências");
    expect(c.steps).toEqual([{ member: "dev", text: "atualize" }]);
    expect(c.when).toEqual({ kind: "time", repeat: "weekly", time: "02:00", weekday: 1 });
    expect(c.enabled).toBe(true);
  });
  it("recusa hora inválida, sem etapas, sem nome ou sem projeto", () => {
    expect(() => checkScheduled({ ...ok, when: { kind: "time", time: "25:00" } })).toThrow(/hora/);
    expect(() => checkScheduled({ ...ok, steps: [] })).toThrow(/etapa/);
    expect(() => checkScheduled({ ...ok, name: "  " })).toThrow(/nome/);
    expect(() => checkScheduled({ ...ok, projectId: "" })).toThrow(/projeto/);
    expect(() => checkScheduled({ ...ok, when: { kind: "outro" } })).toThrow(/quando/);
  });
});
