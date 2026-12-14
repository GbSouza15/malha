import { describe, expect, it } from "vitest";
import { ZapProgress, zapPlan } from "./zapPlan";
import { detectApp, apiFilePath } from "./zapDetect";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const origin = "http://host.docker.internal:40123";

describe("plano de automação do ZAP", () => {
  it("rápida e passiva: só segue os links e lê as respostas", () => {
    const { yaml, phases } = zapPlan({ origin, start: "/", depth: "quick", active: false, js: false });
    expect(phases).toEqual(["links", "passive"]);
    expect(yaml).toContain('urls: ["http://host.docker.internal:40123/"]');
    expect(yaml).toContain("type: spider");
    expect(yaml).toContain("maxDuration: 1");
    expect(yaml).not.toContain("activeScan");
    expect(yaml).not.toContain("spiderAjax");
    expect(yaml).toContain('template: "traditional-json"');
  });

  it("completa com JavaScript, API, login e ataques; nunca atacar fica fora do contexto", () => {
    const { yaml, phases } = zapPlan({
      origin,
      start: "/app",
      depth: "complete",
      active: true,
      js: true,
      api: { file: "api.yaml" },
      login: { loginPath: "/login", checkPath: "/conta", username: "teste@loja.dev", password: 'se"nha' },
      neverAttack: ["/logout"],
    });
    expect(phases).toEqual(["login", "links", "js", "api", "passive", "active"]);
    expect(yaml).toContain('loginPageUrl: "http://host.docker.internal:40123/login"');
    expect(yaml).toContain('password: "se\\"nha"');
    expect(yaml).toContain("responseCode: 200");
    expect(yaml).toContain('method: "cookie"');
    expect(yaml).toContain('apiFile: "/zap/wrk/api.yaml"');
    expect(yaml).toContain("type: spiderAjax");
    expect(yaml).toContain('user: "malha-teste"');
    expect(yaml).toContain("excludePaths:");
    expect(yaml).toContain("maxDuration: 5");
    expect(yaml.indexOf("activeScan")).toBeGreaterThan(yaml.indexOf("passiveScan-wait"));
  });

  it("login que não entrou: a página de quem entrou volta com outro código", () => {
    const p = new ZapProgress(["login", "links"]);
    p.read("Job requestor started");
    p.read("Difference in response code values for message GET http://host.docker.internal:1/conta Expected : 200 Received : 302");
    p.read("Job requestor finished, time taken: 00:00:30");
    p.finish();
    expect(p.snapshot()[0]).toEqual({ id: "login", state: "fail" });
  });

  it("lê o andamento que o ZAP escreve", () => {
    const p = new ZapProgress(["links", "js", "passive"]);
    expect(p.read("Job spider started")).toBe(true);
    p.read("Job spider found 26 URLs");
    p.read("Job spider finished, time taken: 00:01:25");
    p.read("Job spider started");
    p.read("Job spider found 4 URLs");
    p.read("Job spiderAjax started");
    p.read("Job spiderAjax found 12 URLs");
    expect(p.read("qualquer outra linha")).toBe(false);
    p.finish();
    expect(p.snapshot()).toEqual([
      { id: "links", state: "ok", count: 30 },
      { id: "js", state: "ok", count: 12 },
      { id: "passive", state: "wait" },
    ]);
  });
});

describe("o que o app tem", () => {
  it("acha React com Vite e a descrição da API; não sai da pasta do projeto", () => {
    const repo = mkdtempSync(join(tmpdir(), "malha-detect-"));
    writeFileSync(join(repo, "package.json"), JSON.stringify({ dependencies: { react: "19" }, devDependencies: { vite: "7" } }));
    mkdirSync(join(repo, "docs"));
    writeFileSync(join(repo, "docs", "openapi.yaml"), "openapi: 3.0.0");
    expect(detectApp(repo)).toEqual({ js: "Vite + React", apiFile: "docs/openapi.yaml" });
    expect(apiFilePath(repo, "docs/openapi.yaml")).toBe(join(repo, "docs", "openapi.yaml"));
    expect(apiFilePath(repo, "../fora.yaml")).toBeNull();
    expect(detectApp(mkdtempSync(join(tmpdir(), "malha-detect-")))).toEqual({ js: null, apiFile: null });
  });
});
