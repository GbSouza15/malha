import { describe, expect, it } from "vitest";
import { checkFeedUrl, compareVersions, readFeedUrl } from "./update-config";

describe("readFeedUrl", () => {
  it("lê a url do app-update.yml gerado pelo electron-builder", () => {
    const yml = ["provider: generic", "url: https://updates.exemplo.com/malha", "updaterCacheDirName: malha-updater", ""].join("\n");
    expect(readFeedUrl(yml)).toBe("https://updates.exemplo.com/malha");
  });

  it("aceita aspas e ignora outras chaves parecidas", () => {
    expect(readFeedUrl('url: "https://a.b/c"')).toBe("https://a.b/c");
    expect(readFeedUrl("channelUrl: https://x.y")).toBeUndefined();
    expect(readFeedUrl("provider: generic")).toBeUndefined();
  });
});

describe("checkFeedUrl", () => {
  it("aceita https", () => {
    expect(checkFeedUrl("https://updates.exemplo.com/malha")).toEqual({ ok: true, url: "https://updates.exemplo.com/malha" });
  });

  it("recusa http para servidores de verdade (alguém no caminho poderia trocar o instalador)", () => {
    expect(checkFeedUrl("http://updates.exemplo.com/malha")).toMatchObject({ ok: false, reason: expect.stringContaining("https") });
  });

  it("aceita http só quando o servidor é a própria máquina (teste local)", () => {
    for (const host of ["127.0.0.1:8099", "localhost:8099"]) expect(checkFeedUrl(`http://${host}/`).ok).toBe(true);
    // pegadinha: um nome que só COMEÇA com localhost não é loopback
    expect(checkFeedUrl("http://localhost.evil.com/").ok).toBe(false);
    expect(checkFeedUrl("http://127.0.0.1.evil.com/").ok).toBe(false);
  });

  it("recusa ausência, lixo e outros protocolos", () => {
    expect(checkFeedUrl(undefined)).toMatchObject({ ok: false, reason: expect.stringContaining("não tem um servidor") });
    expect(checkFeedUrl("não é url")).toMatchObject({ ok: false, reason: expect.stringContaining("inválida") });
    expect(checkFeedUrl("ftp://x.y/z").ok).toBe(false);
    expect(checkFeedUrl("file:///C:/malha").ok).toBe(false);
  });
});

describe("compareVersions", () => {
  it("ordena por número, não por texto", () => {
    expect(compareVersions("0.10.0", "0.9.0")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "1.0.1")).toBeLessThan(0);
    expect(compareVersions("2.0", "2.0.0")).toBe(0);
    expect(compareVersions("0.1.1-beta.1", "0.1.0")).toBeGreaterThan(0);
  });
});
