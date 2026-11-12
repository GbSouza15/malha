import { describe, expect, it } from "vitest";
import type { RunEvent } from "@malha/engine/types";
import { relativizePaths, runCwd } from "./runview";

describe("relativizePaths", () => {
  const cwd = "C:\\Users\\x\\proj";

  it("encurta caminhos com \\ ou / e ignora o que não é da pasta", () => {
    expect(relativizePaths("Write C:\\Users\\x\\proj\\src\\a.js", cwd)).toBe("Write src\\a.js");
    expect(relativizePaths("Read C:/Users/x/proj/src/a.js", cwd)).toBe("Read src/a.js");
    expect(relativizePaths("Read D:\\outro\\a.js", cwd)).toBe("Read D:\\outro\\a.js");
    expect(relativizePaths("sem caminho", cwd)).toBe("sem caminho");
  });

  it("aceita a pasta com barra no fim ou escrita com /", () => {
    expect(relativizePaths("Read C:\\Users\\x\\proj\\a.js", "C:\\Users\\x\\proj\\")).toBe("Read a.js");
    expect(relativizePaths("Read C:\\Users\\x\\proj\\a.js", "C:/Users/x/proj")).toBe("Read a.js");
  });

  it("sem pasta conhecida, devolve o texto como está", () => {
    expect(relativizePaths("Write C:\\Users\\x\\proj\\a.js", undefined)).toBe("Write C:\\Users\\x\\proj\\a.js");
  });

  it("não confunde pasta irmã com mesmo prefixo", () => {
    expect(relativizePaths("Read C:\\proj-2\\a.js", "C:\\proj")).toBe("Read C:\\proj-2\\a.js");
  });
});

describe("runCwd", () => {
  it("lê a pasta do evento de início", () => {
    const started = { type: "run.started", graphId: "g", task: "t", cwd: "/p", runId: "r", seq: 1, ts: "" } as RunEvent;
    expect(runCwd([started])).toBe("/p");
    expect(runCwd([])).toBeUndefined();
  });
});
