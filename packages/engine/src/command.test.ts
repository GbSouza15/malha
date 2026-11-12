import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCommand } from "./command.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "malha-cmd-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Comando que grava o próprio pid e fica dormindo (o pid é o do `node`, filho do shell). */
const sleeper = `node -e "require('fs').writeFileSync('pid.txt', String(process.pid)); setTimeout(() => {}, 60000)"`;

async function waitForPid(): Promise<number> {
  const file = join(dir, "pid.txt");
  for (let i = 0; i < 100 && !existsSync(file); i++) await sleep(100);
  await sleep(50);
  return Number(readFileSync(file, "utf8"));
}

describe("runCommand", () => {
  it("devolve o código de saída como dado, sem lançar", async () => {
    const ok = await runCommand(`node -e "console.log('oi')"`, { cwd: dir });
    expect(ok).toMatchObject({ ok: true, exitCode: 0 });
    expect(ok.stdout).toContain("oi");

    const bad = await runCommand(`node -e "process.exit(3)"`, { cwd: dir });
    expect(bad).toMatchObject({ ok: false, exitCode: 3, timedOut: false });
  });

  it("cancelar rejeita e mata o processo filho do shell (não deixa órfão)", async () => {
    const ac = new AbortController();
    const p = runCommand(sleeper, { cwd: dir, signal: ac.signal });
    const pid = await waitForPid();
    expect(alive(pid)).toBe(true);

    ac.abort();
    await expect(p).rejects.toThrow(/cancelado/);
    await sleep(500);
    expect(alive(pid)).toBe(false);
  });

  it("estourar o tempo também mata a árvore e marca timedOut", async () => {
    const p = runCommand(sleeper, { cwd: dir, timeoutMs: 1500 });
    const pid = await waitForPid();
    const res = await p;
    expect(res).toMatchObject({ ok: false, timedOut: true });
    await sleep(500);
    expect(alive(pid)).toBe(false);
  });

  it("já cancelado antes de começar: rejeita sem deixar nada rodando", async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(runCommand(sleeper, { cwd: dir, signal: ac.signal })).rejects.toThrow(/cancelado/);
  });
});
