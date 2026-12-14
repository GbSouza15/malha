import { describe, expect, it } from "vitest";
import { relativeTo } from "./codePaths";

describe("relativeTo", () => {
  it("tira a pasta da sessão de um caminho do Windows, sem ligar para maiúsculas", () => {
    expect(relativeTo("C:\\proj\\app", "C:\\proj\\app\\src\\a.cs")).toBe("src/a.cs");
    expect(relativeTo("C:\\Proj\\App\\", "c:/proj/app/src/a.cs")).toBe("src/a.cs");
  });
  it("aceita caminho relativo e recusa o que está fora da sessão", () => {
    expect(relativeTo("/home/x/p", "./src/a.ts")).toBe("src/a.ts");
    expect(relativeTo("/home/x/p", "/home/x/p/src/a.ts")).toBe("src/a.ts");
    expect(relativeTo("/home/x/p", "/home/x/other/a.ts")).toBeNull();
    expect(relativeTo("/home/x/p", "/home/x/p2/a.ts")).toBeNull();
    expect(relativeTo("C:\\proj", "C:\\proj")).toBeNull();
  });
});
