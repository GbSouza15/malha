import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseGraph } from "@malha/graph-schema";
import { checkLine, compareCheck, summarizeChecks, type CheckOutput } from "./check-report.js";
import { MAX_METRIC_PATTERN, runCheck } from "./checks.js";
import { runGraph } from "./executor.js";
import { builtinInfraFindings, findInfraFiles, parseInfraJson } from "./infra.js";
import { scanSecrets, scanText } from "./secrets.js";
import type { AgentRunner, CheckResult, RunEvent } from "./types.js";

const dirs: string[] = [];
const servers: Server[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "malha-check2-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  for (const s of servers.splice(0)) s.close();
});

// Montadas por partes para o próprio arquivo de teste não parecer conter segredos.
const AWS = "AKIA" + "IOSFODNN7EXAMPLE";
const GH = "ghp_" + "a".repeat(36);

describe("segredos (busca embutida)", () => {
  it("acha chaves conhecidas e senhas no código, sem devolver o valor inteiro", () => {
    const found = scanText(`const k = "${AWS}";\nconst token = "${GH}";\ndb.password = "s3nh4-Forte!x";\n`, "a.js");
    expect(found.map((f) => [f.line, f.kind])).toEqual([
      [1, "chave da AWS"],
      [2, "token do GitHub"],
      [3, "senha ou chave no código"],
    ]);
    for (const f of found) expect(f.preview).toMatch(/^.{4}…\(\d+\)$/);
  });

  it("ignora exemplos e leitura de variável de ambiente", () => {
    expect(scanText(`password = "changeme123"\napiKey: "\${process.env.KEY}"\nsecret = "<seu-segredo>"`, "a.js")).toEqual([]);
  });

  it("varre a pasta pulando node_modules e lockfiles", async () => {
    const d = tmp();
    mkdirSync(join(d, "node_modules", "x"), { recursive: true });
    writeFileSync(join(d, "node_modules", "x", "i.js"), `k="${AWS}"`);
    writeFileSync(join(d, "package-lock.json"), `"${AWS}"`);
    writeFileSync(join(d, "config.js"), `export const key = "${AWS}";`);
    const found = await scanSecrets(d);
    expect(found.map((f) => f.file)).toEqual(["config.js"]);
  });

  it("como verificação: conta os achados e piora quando aparece um novo", async () => {
    const d = tmp();
    writeFileSync(join(d, "a.js"), "ok\n");
    const before = await runCheck({ kind: "secrets" }, d);
    writeFileSync(join(d, "b.js"), `const k = "${AWS}";\n`);
    const after = await runCheck({ kind: "secrets" }, d);
    expect(before).toMatchObject({ ok: true, metrics: { findings: 0 } });
    expect(after).toMatchObject({ ok: false, metrics: { findings: 1 } });
    expect(after.problems[0]).toMatch(/^b\.js:1: chave da AWS/);
    expect(compareCheck(before, after)).toBe("worse");
  });
});

describe("infraestrutura", () => {
  it("regras embutidas para Dockerfile, compose e Terraform", () => {
    const d = tmp();
    writeFileSync(join(d, "Dockerfile"), "FROM node:latest\nADD https://x.io/a.sh /a.sh\nRUN curl -s https://x.io | sh\nENV API_KEY=abc\n");
    writeFileSync(join(d, "docker-compose.yml"), "services:\n  app:\n    privileged: true\n");
    mkdirSync(join(d, "infra"));
    writeFileSync(join(d, "infra", "main.tf"), 'cidr_blocks = ["0.0.0.0/0"]\nacl = "public-read"\n');
    const files = findInfraFiles(d);
    expect(files).toEqual({ dockerfiles: ["Dockerfile"], compose: ["docker-compose.yml"], terraform: ["infra/main.tf"] });
    const found = builtinInfraFindings(d, files);
    expect(found).toEqual([
      expect.stringContaining("Dockerfile:1: imagem sem versão fixa"),
      expect.stringContaining("Dockerfile:2: ADD baixando"),
      expect.stringContaining("Dockerfile:3: script da internet"),
      expect.stringContaining("Dockerfile:4: segredo gravado"),
      expect.stringContaining("Dockerfile: o container roda como root"),
      expect.stringContaining("docker-compose.yml:3: container privilegiado"),
      expect.stringContaining("infra/main.tf:1: acesso liberado"),
      expect.stringContaining("infra/main.tf:2: bucket público"),
    ]);
  });

  it("Dockerfile bem feito não tem achados; projeto sem infraestrutura é pulado", async () => {
    const d = tmp();
    writeFileSync(join(d, "Dockerfile"), "FROM node:22-alpine AS build\nFROM node:22-alpine\nUSER node\n");
    expect(builtinInfraFindings(d, findInfraFiles(d))).toEqual([]);
    expect(await runCheck({ kind: "infra" }, tmp())).toMatchObject({ skipped: "sem Dockerfile, compose ou Terraform" });
  });

  it("lê a saída JSON do Trivy e do Checkov", () => {
    const trivy = JSON.stringify({ Results: [{ Target: "Dockerfile", Misconfigurations: [{ ID: "DS002", Title: "root user", Status: "FAIL" }, { ID: "X", Status: "PASS" }] }] });
    expect(parseInfraJson("trivy", trivy)).toEqual({ count: 1, items: ["Dockerfile: DS002 root user"] });
    const checkov = JSON.stringify({ results: { failed_checks: [{ check_id: "CKV_1", check_name: "S3 público", file_path: "/main.tf", file_line_range: [3, 9] }] } });
    expect(parseInfraJson("checkov", checkov)).toEqual({ count: 1, items: ["main.tf:3: CKV_1 S3 público"] });
  });
});

describe("desempenho", () => {
  it("mede o número da saída (mediana das repetições) ou o tempo do comando", async () => {
    const d = tmp();
    writeFileSync(join(d, "b.js"), "console.log('ops: ' + (100 + Number(process.env.EXTRA ?? 0)))");
    const r = await runCheck({ kind: "bench", command: "node b.js", metric: "ops: (\\d+)", repeat: 2 }, d);
    expect(r).toMatchObject({ ok: true, metrics: { value: 100, unit: "" }, bench: { lowerIsBetter: false, tolerancePct: 10 } });
    const t = await runCheck({ kind: "bench", command: "node -e 0", repeat: 1 }, d);
    expect(t).toMatchObject({ ok: true, metrics: { unit: "ms" }, bench: { lowerIsBetter: true } });
    const miss = await runCheck({ kind: "bench", command: "node -e 0", metric: "ops: (\\d+)", repeat: 1 }, d);
    expect(miss.ok).toBe(false);
  });

  it("a expressão do pipeline tem tamanho limitado e só procura no fim da saída", async () => {
    const d = tmp();
    const long = await runCheck({ kind: "bench", command: "node -e 0", metric: `(${"a".repeat(MAX_METRIC_PATTERN)})`, repeat: 1 }, d);
    expect(long).toMatchObject({ ok: false, problems: [expect.stringContaining("longa demais")] });
    // 40 KB de saída: o número no fim é achado; o do começo fica fora dos 16 KB finais
    writeFileSync(join(d, "fim.js"), "console.log('x'.repeat(40000)); console.log('ops: 7')");
    writeFileSync(join(d, "inicio.js"), "console.log('ops: 5'); console.log('x'.repeat(40000))");
    expect(await runCheck({ kind: "bench", command: "node fim.js", metric: "ops: (\\d+)", repeat: 1 }, d)).toMatchObject({ ok: true, metrics: { value: 7 } });
    expect(await runCheck({ kind: "bench", command: "node inicio.js", metric: "ops: (\\d+)", repeat: 1 }, d)).toMatchObject({ ok: false });
  });

  it("só conta como mudança fora da tolerância", () => {
    const res = (value: number): CheckResult => ({
      key: "bench",
      kind: "bench",
      label: "Desempenho",
      command: "x",
      ok: true,
      exitCode: 0,
      durationMs: 1,
      metrics: { value, unit: "ms" },
      problems: [],
      bench: { lowerIsBetter: true, tolerancePct: 10 },
    });
    expect(compareCheck(res(100), res(108))).toBe("same");
    expect(compareCheck(res(100), res(125))).toBe("worse");
    expect(compareCheck(res(100), res(80))).toBe("better");
    expect(checkLine(res(125), res(100))).toBe("✓ Desempenho: 125 ms (antes: 100 ms) · piorou");
    // Pior por desempenho reprova mesmo com o comando passando.
    expect(summarizeChecks({ failOn: "worse", compare: true }, [res(125)], () => res(100)).passou).toBe(false);
  });
});

describe("teste no ar", () => {
  const serve = (handler: (path: string) => { status: number; body: string }) =>
    new Promise<string>((resolve) => {
      const s = createServer((req, res) => {
        const r = handler(req.url ?? "/");
        res.writeHead(r.status, { "content-type": "text/html" });
        res.end(r.body);
      });
      servers.push(s);
      s.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(s.address() as AddressInfo).port}`));
    });

  it("confere status, texto da página e tempo de resposta", async () => {
    const base = await serve((p) => (p === "/" ? { status: 200, body: "<h1>Bem-vindo</h1>" } : { status: 500, body: "erro" }));
    expect(await runCheck({ kind: "smoke", url: `${base}/`, contains: "Bem-vindo", repeat: 2 }, tmp())).toMatchObject({
      ok: true,
      metrics: { status: 200 },
    });
    const bad = await runCheck({ kind: "smoke", url: `${base}/quebrado`, contains: "Bem-vindo", repeat: 1 }, tmp());
    expect(bad.ok).toBe(false);
    expect(bad.problems).toEqual([`GET ${base}/quebrado respondeu 500`, 'a página não contém "Bem-vindo"']);
  });

  it("servidor fora do ar vira falha explicada, não erro da run", async () => {
    const r = await runCheck({ kind: "smoke", url: "http://127.0.0.1:9/", repeat: 1 }, tmp());
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toMatch(/^GET http:\/\/127\.0\.0\.1:9\/: /);
  });
});

describe("na run: segredo novo reprova", () => {
  it("o agente grava uma chave; a verificação compara com antes e devolve onde está", async () => {
    const dir = tmp();
    writeFileSync(join(dir, "app.js"), "export const x = 1;\n");
    const runner: AgentRunner = {
      async run() {
        writeFileSync(join(dir, "config.js"), `export const key = "${AWS}";\n`);
        return { output: { text: "ok" }, text: "ok", costUsd: 0 };
      },
    };
    const graph = parseGraph({
      version: 1,
      id: "g",
      name: "g",
      entry: "dev",
      nodes: [
        { id: "dev", type: "agent", role: "dev", systemPrompt: "" },
        { id: "v", type: "check", checks: [{ kind: "secrets" }] },
        { id: "fim", type: "end" },
      ],
      edges: [
        { id: "a", from: "dev", to: "v" },
        { id: "b", from: "v", to: "fim" },
      ],
    });
    const events: RunEvent[] = [];
    const res = await runGraph({ graph, task: "t", cwd: dir, runner, sink: { emit: (e) => void events.push(e) } });
    const out = res.outputs.v as CheckOutput;
    expect(out).toMatchObject({ passou: false, piorou: true });
    expect(out.problemas).toEqual([expect.stringMatching(/^\[Segredos\] config\.js:1: chave da AWS/)]);
    expect(JSON.stringify(events)).not.toContain(AWS); // o segredo nunca vai para o histórico
  });
});
