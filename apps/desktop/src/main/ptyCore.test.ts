import { describe, expect, it } from "vitest";
import { Activity, agentDef, Backlog, ptyEnv, shellPath, spawnArgs } from "./ptyCore";

describe("terminais", () => {
  it("abre o agente pelo caminho achado, entre aspas do PowerShell", () => {
    expect(spawnArgs(null)).toEqual(["-NoLogo"]);
    expect(spawnArgs("C:\\Users\\o'neil\\bin\\claude.cmd")).toEqual(["-NoLogo", "-NoExit", "-Command", "& 'C:\\Users\\o''neil\\bin\\claude.cmd'"]);
  });

  it("só conhece os agentes da lista", () => {
    expect(agentDef("codex")?.bin).toBe("codex");
    expect(agentDef("rm -rf")).toBeUndefined();
  });

  it("prefere o pwsh; senão, o PowerShell do Windows", () => {
    expect(shellPath(() => "C:\\pwsh\\pwsh.exe")).toBe("C:\\pwsh\\pwsh.exe");
    expect(shellPath(() => null, { SystemRoot: "Z:\\nao-existe" })).toBe("powershell.exe");
  });

  it("tira do ambiente o que é do Electron", () => {
    const env = ptyEnv({ PATH: "x", ELECTRON_RUN_AS_NODE: "1", NODE_OPTIONS: "--inspect", HOME: "h" });
    expect(env).toMatchObject({ PATH: "x", HOME: "h", TERM_PROGRAM: "Malha" });
    expect(env).not.toHaveProperty("ELECTRON_RUN_AS_NODE");
    expect(env).not.toHaveProperty("NODE_OPTIONS");
  });

  it("guarda só o fim da saída", () => {
    const b = new Backlog(10);
    b.push("abcdef");
    b.push("ghijkl");
    expect(b.text()).toBe("ghijkl");
    b.push("0123456789XYZ");
    expect(b.text()).toBe("3456789XYZ");
  });

  it("trabalhando com saída; parado depois de um tempo; o eco do teclado não conta", () => {
    const a = new Activity();
    a.input(1000);
    expect(a.output(1100, 1)).toBe(false); // eco
    expect(a.busy).toBe(false);
    expect(a.output(5000, 200)).toBe(true);
    expect(a.tick(6000)).toBe(false);
    expect(a.tick(5000 + Activity.IDLE_MS + 1)).toBe(true);
    expect(a.busy).toBe(false);
  });
});
