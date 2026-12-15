import { describe, expect, it } from "vitest";
import { isNearBottom } from "./stickToBottom";

describe("isNearBottom", () => {
  it("conta como fim até 80 px de distância", () => {
    expect(isNearBottom({ scrollHeight: 1000, scrollTop: 600, clientHeight: 400 })).toBe(true);
    expect(isNearBottom({ scrollHeight: 1000, scrollTop: 530, clientHeight: 400 })).toBe(true);
    expect(isNearBottom({ scrollHeight: 1000, scrollTop: 500, clientHeight: 400 })).toBe(false);
  });
});
