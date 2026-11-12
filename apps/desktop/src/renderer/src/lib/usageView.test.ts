import { describe, expect, it } from "vitest";
import { byModel, compact, dailySeries, planName, resetText, shortDate, totals, windowLabel, windowShort } from "./usageView";

const now = new Date(2026, 10, 6, 12); // 6 nov 2026
const row = (date: string, model: string, input: number, output: number, cacheRead = 0, responses = 1) => ({ date, model, input, output, cacheRead, responses });

describe("uso", () => {
  it("nomeia as janelas do plano", () => {
    expect(windowLabel({ minutes: 300 })).toBe("5 horas");
    expect(windowLabel({ minutes: 10080 })).toBe("Semanal");
    expect(windowLabel({ minutes: 43200 })).toBe("Mensal (30 dias)");
    expect(windowLabel({ minutes: 10080, model: "Opus" })).toBe("Semanal · Opus");
    expect(windowLabel({ minutes: 2880 })).toBe("2 dias");
    expect(windowShort({ minutes: 43200 })).toBe("mês");
  });

  it("diz quando o limite volta", () => {
    const t = Date.parse("2026-11-06T12:00:00Z");
    expect(resetText("2026-11-06T12:20:00Z", t)).toBe("volta em 20 min");
    expect(resetText("2026-11-06T14:05:00Z", t)).toBe("volta em 2 h 5 min");
    expect(resetText("2026-11-10T12:00:00Z", t)).toBe("volta em 4 dias");
    expect(resetText("2026-11-06T11:00:00Z", t)).toBe("já voltou");
    expect(resetText(null, t)).toBe("");
  });

  it("escreve números e planos", () => {
    expect(compact(58_035_322)).toBe("58,0 mi");
    expect(compact(155_452)).toBe("155 mil");
    expect(compact(942)).toBe("942");
    expect(compact(3_398_117_106)).toBe("3,4 bi");
    expect(planName("max")).toBe("Max");
    expect(planName(null)).toBe("");
    expect(shortDate("2026-11-06")).toBe("6 nov");
  });

  const rows = [row("2026-11-06", "a", 100, 10, 5000, 2), row("2026-10-31", "a", 50, 5), row("2026-10-30", "b", 900, 100), row("2026-10-08", "b", 7, 3)];

  it("soma a semana e o mês, sem misturar o cache", () => {
    expect(totals(rows, 7, now)).toEqual({ tokens: 165, cacheRead: 5000, responses: 3 });
    expect(totals(rows, 30, now)).toEqual({ tokens: 1175, cacheRead: 5000, responses: 5 });
  });

  it("série diária tem todos os dias, inclusive os sem uso", () => {
    const s = dailySeries(rows, 30, now);
    expect(s).toHaveLength(30);
    expect(s[0]!.date).toBe("2026-10-08");
    expect(s[0]!.tokens).toBe(10);
    expect(s.at(-1)).toEqual({ date: "2026-11-06", tokens: 110, responses: 2 });
    expect(s[1]!.tokens).toBe(0);
  });

  it("por modelo, do mais usado para o menos", () => {
    expect(byModel(rows, now)).toEqual([
      { model: "b", tokens7: 0, tokens30: 1010, responses30: 2 },
      { model: "a", tokens7: 165, tokens30: 165, responses30: 3 },
    ]);
  });
});
