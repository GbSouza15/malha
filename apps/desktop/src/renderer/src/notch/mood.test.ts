import { describe, expect, it } from "vitest";
import { moodOf, REACTION_MS, SLEEP_AFTER_MS } from "./mood";

const base = { asks: 0, running: 0, playing: false, lastActivity: 0, now: 1_000 };

describe("humor do personagem", () => {
  it("o que precisa de você vem antes de tudo", () => {
    expect(moodOf({ ...base, asks: 1, running: 2, playing: true, lastFinish: { ok: true, at: 1_000 } })).toBe("waiting");
  });

  it("comemora ou fica triste por alguns segundos depois que uma execução termina", () => {
    expect(moodOf({ ...base, lastFinish: { ok: true, at: 900 } })).toBe("happy");
    expect(moodOf({ ...base, lastFinish: { ok: false, at: 900 } })).toBe("sad");
    expect(moodOf({ ...base, now: 900 + REACTION_MS + 1, lastActivity: 900, lastFinish: { ok: true, at: 900 } })).toBe("idle");
  });

  it("trabalhando, com música, parado e cochilando", () => {
    expect(moodOf({ ...base, running: 1 })).toBe("working");
    expect(moodOf({ ...base, playing: true })).toBe("music");
    expect(moodOf(base)).toBe("idle");
    expect(moodOf({ ...base, now: SLEEP_AFTER_MS + 1 })).toBe("sleep");
    // Com música tocando ele não dorme
    expect(moodOf({ ...base, playing: true, now: SLEEP_AFTER_MS + 1 })).toBe("music");
  });
});
