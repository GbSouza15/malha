import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkLine } from "./check-report.js";
import { git } from "./git.js";
import {
  checkSonarServer,
  dockerReachableUrl,
  formatSonarIssue,
  parseReportTask,
  resolveSonarServer,
  runSonarAnalysis,
  inSonarQueue,
  argvSpawnSpec,
  cmdEscapeArg,
  scannerCommand,
  sonarExclusions,
  sonarUrlProblem,
  sonarBriefing,
  sonarProblems,
  sonarSecurity,
  sonarProjects,
  sonarProjectKey,
} from "./sonarqube.js";
import { parseGraph } from "@malha/graph-schema";
import { runGraph } from "./executor.js";

const dirs: string[] = [];
const servers: Server[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "malha-sonar-test-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  for (const s of servers.splice(0)) s.close();
});

const TOKEN = "squ_" + "f".repeat(40);
const base = { key: "sonar:auto", kind: "sonar" as const, label: "SonarQube" };

/** Um SonarQube de mentira: responde como a API de verdade e guarda o que recebeu. */
async function fakeSonar(opts: { status?: string; issues?: () => unknown[]; gate?: string } = {}) {
  const seen: Array<{ path: string; auth?: string }> = [];
  const server = createServer((req: IncomingMessage, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    seen.push({ path: `${url.pathname}${url.search}`, auth: req.headers.authorization });
    const send = (body: unknown, code = 200) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const authed = req.headers.authorization === `Bearer ${TOKEN}`;
    switch (url.pathname) {
      case "/api/system/status":
        return send({ status: opts.status ?? "UP", version: "26.10.0" });
      case "/api/authentication/validate":
        return send({ valid: authed });
      case "/api/navigation/global":
        return send({ edition: "community" });
      case "/api/ce/task":
        return send({ task: { status: "SUCCESS" } });
      case "/api/issues/search":
        return authed ? send({ total: opts.issues?.().length ?? 0, issues: opts.issues?.() ?? [] }) : send({}, 401);
      case "/api/hotspots/search":
        return authed ? send({ hotspots: [{ key: "h1", component: "malha_x:src/s.ts", line: 2, message: "cookie", vulnerabilityProbability: "LOW" }] }) : send({}, 401);
      case "/api/qualitygates/project_status":
        return send({ projectStatus: { status: opts.gate ?? "OK" } });
      case "/api/components/search_projects":
        return authed ? send({ components: [{ key: "malha_loja", name: "loja", analysisDate: "2026-12-10T10:00:00+0000" }, { key: "malha_api" }] }) : send({}, 401);
      default:
        return send({ errors: [{ msg: "não existe" }] }, 404);
    }
  }).listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise((r) => server.once("listening", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

/** Um `sonar-scanner` de mentira: grava o report-task.txt na pasta de trabalho e anota o ambiente que recebeu. */
function fakeScanner(): { find: (name: string) => string | null; log: string } {
  const bin = tmp();
  const log = join(bin, "args.json");
  writeFileSync(
    join(bin, "scanner.js"),
    `const fs = require("fs"), path = require("path");
     const args = process.argv.slice(2);
     const wd = args.find((a) => a.startsWith("-Dsonar.working.directory=")).split("=")[1];
     fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args, token: process.env.SONAR_TOKEN }));
     fs.writeFileSync(path.join(wd, "report-task.txt"), "projectKey=x\\nceTaskId=AYtask1\\nceTaskUrl=http://x/api/ce/task?id=AYtask1\\n");`,
  );
  const exe = process.platform === "win32" ? join(bin, "sonar-scanner.cmd") : join(bin, "sonar-scanner");
  writeFileSync(exe, process.platform === "win32" ? `@node "%~dp0scanner.js" %*\r\n` : `#!/bin/sh\nexec node "$(dirname "$0")/scanner.js" "$@"\n`, { mode: 0o755 });
  return { find: (name) => (name === "sonar-scanner" ? exe : null), log };
}

describe("SonarQube: peças", () => {
  it("servidor: opções da run, senão o ambiente, senão localhost:9000", () => {
    expect(resolveSonarServer(undefined, {})).toEqual({ url: "http://localhost:9000", token: undefined, branches: false, queue: true });
    expect(resolveSonarServer(undefined, { SONAR_HOST_URL: "http://sq:9000/", SONAR_TOKEN: "t" })).toMatchObject({ url: "http://sq:9000", token: "t" });
    expect(resolveSonarServer({ url: "http://a:1", token: "x", branches: true }, { SONAR_TOKEN: "t" })).toEqual({ url: "http://a:1", token: "x", branches: true, queue: true });
  });

  it("chave do projeto: a do sonar-project.properties, senão a pasta do repositório (também num worktree)", async () => {
    const withFile = tmp();
    writeFileSync(join(withFile, "sonar-project.properties"), "# comentário\nsonar.projectKey = minha-chave\n");
    expect(await sonarProjectKey(withFile)).toBe("minha-chave");

    const repo = join(tmp(), "meu projeto");
    mkdirSync(repo);
    await git(repo, ["init", "-q"]);
    writeFileSync(join(repo, "a.txt"), "a");
    await git(repo, ["add", "."]);
    await git(repo, ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "a"]);
    const wt = join(tmp(), "work-abc123");
    await git(repo, ["worktree", "add", "-q", wt]);
    expect(await sonarProjectKey(repo)).toBe("malha_meu_projeto");
    expect(await sonarProjectKey(wt)).toBe("malha_meu_projeto");
  });

  it("no Docker, localhost vira o host; o token nunca entra na linha de comando", () => {
    expect(dockerReachableUrl("http://localhost:9000")).toBe("http://host.docker.internal:9000");
    expect(dockerReachableUrl("http://127.0.0.1:9000/sq")).toBe("http://host.docker.internal:9000/sq");
    expect(dockerReachableUrl("https://sonar.empresa.com")).toBe("https://sonar.empresa.com");
    const p = { cwd: "C:/proj", workDir: "C:/tmp/w", serverUrl: "http://localhost:9000", projectKey: "k", hasPropertiesFile: false, containerName: "malha-scan-1" };
    const docker = scannerCommand({ mode: "docker", exe: "docker" }, p);
    expect(docker.exe).toBe("docker");
    expect(docker.args.slice(0, 2)).toEqual(["run", "--rm"]);
    expect(docker.display).toContain("-e SONAR_TOKEN ");
    expect(docker.args).toContain("SONAR_HOST_URL=http://host.docker.internal:9000");
    expect(docker.args).toContain("C:/proj:/usr/src");
    expect(docker.args.some((a) => a.startsWith("-Dsonar.exclusions="))).toBe(true);
    expect(docker.display).not.toContain("branch");
    const native = scannerCommand({ mode: "native", exe: "C:/sq/sonar-scanner.bat" }, { ...p, hasPropertiesFile: true, branch: "malha-1" });
    expect(native.display).not.toContain("exclusions");
    expect(native.args).toContain("-Dsonar.branch.name=malha-1");
    expect(native.args).toContain("-Dsonar.host.url=http://localhost:9000");
  });

  it("lista os projetos do servidor com gate, problemas e data", async () => {
    const sq = await fakeSonar({ issues: () => [{ key: "i1" }, { key: "i2" }], gate: "ERROR" });
    const rows = await sonarProjects({ url: sq.url, token: TOKEN });
    expect(rows).toEqual([
      { key: "malha_loja", name: "loja", gate: "ERROR", issues: 2, analyzedAt: "2026-12-10T10:00:00+0000", url: `${sq.url}/dashboard?id=malha_loja` },
      { key: "malha_api", name: "malha_api", gate: "ERROR", issues: 2, analyzedAt: null, url: `${sq.url}/dashboard?id=malha_api` },
    ]);
    expect(sq.seen.every((r) => r.path === "/api/system/status" || r.auth === `Bearer ${TOKEN}`)).toBe(true);
  });

  it("junta as exclusões da pessoa às do Malha ou às do arquivo do projeto", () => {
    expect(sonarExclusions(["*.min.js", "gen/**"], { has: false })).toMatch(/node_modules.*,\*\.min\.js,gen\/\*\*$/);
    expect(sonarExclusions([], { has: true, exclusions: "legacy/**" })).toBeNull();
    expect(sonarExclusions(["gen/**"], { has: true, exclusions: "legacy/**, vendor/**" })).toBe("legacy/**,vendor/**,gen/**");
    // Padrão estranho no arquivo do repositório: não passa pela linha de comando, vale só o arquivo
    expect(sonarExclusions(["gen/**"], { has: true, exclusions: "a&calc" })).toBeNull();
    // Padrão estranho da pessoa é descartado
    expect(sonarExclusions(["ok/**", "x y", "a,b", "c&d"], { has: false })).toMatch(/,ok\/\*\*$/);
    const p = { cwd: "C:/proj", workDir: "C:/tmp/w", serverUrl: "http://localhost:9000", projectKey: "k", hasPropertiesFile: true, containerName: "c", exclusions: ["gen/**"], fileExclusions: "legacy/**" };
    expect(scannerCommand({ mode: "native", exe: "sonar-scanner" }, p).args).toContain("-Dsonar.exclusions=legacy/**,gen/**");
  });

  it("lê o report-task.txt e escreve os problemas", () => {
    expect(parseReportTask("projectKey=k\r\nceTaskId=AY1\r\nceTaskUrl=http://x/api/ce/task?id=AY1\r\n")).toMatchObject({ ceTaskId: "AY1" });
    expect(formatSonarIssue({ component: "k:src/a.ts", line: 4, rule: "typescript:S1481", message: "Remove x", impacts: [{ severity: "MEDIUM" }] })).toBe(
      "src/a.ts:4: [médio] Remove x (typescript:S1481)",
    );
    const t = Date.parse("2026-10-30T12:00:00Z");
    const old = { component: "k:a.js", message: "velho", creationDate: "2026-10-01T00:00:00+0000" };
    const fresh = { component: "k:b.js", message: "novo", creationDate: "2026-10-30T12:00:05+0000" };
    expect(sonarProblems([fresh, old], t)).toEqual({ fresh: 1, problems: ["novo: b.js: novo"] });
    expect(sonarProblems([old], t)).toEqual({ fresh: 0, problems: ["a.js: velho"] });
  });
});

describe("SonarQube: nada do repositório vira comando", () => {
  it("chave do projeto do sonar-project.properties só com os caracteres que o SonarQube aceita", async () => {
    const d = tmp();
    writeFileSync(join(d, "sonar-project.properties"), 'sonar.projectKey=x" & calc & "\n');
    await expect(sonarProjectKey(d)).rejects.toThrow(/chave do projeto no sonar-project.properties é inválida/);
    writeFileSync(join(d, "sonar-project.properties"), "sonar.projectKey=org.empresa:meu-app_1.0\n");
    expect(await sonarProjectKey(d)).toBe("org.empresa:meu-app_1.0");
  });

  it("endereço do servidor: só http(s) de verdade, sem espaços, aspas ou caracteres de shell", () => {
    for (const ok of ["http://localhost:9000", "https://sonar.empresa.com/sq", "http://[::1]:9000"]) expect(sonarUrlProblem(ok)).toBeNull();
    for (const bad of ["http://x:9000 & calc", 'http://a"b', "http://a|b", "ftp://x", "javascript:alert(1)", "localhost:9000", "", "http://a$(id)"]) {
      expect(sonarUrlProblem(bad)).toMatch(/inválido/);
    }
  });

  it("o comando recusa chave, endereço ou branch suspeitos, mesmo chamado direto", () => {
    const p = { cwd: "C:/proj", workDir: "C:/tmp/w", serverUrl: "http://localhost:9000", projectKey: "k", hasPropertiesFile: false, containerName: "c" };
    const native = { mode: "native" as const, exe: "sonar-scanner" };
    expect(() => scannerCommand(native, { ...p, projectKey: "k&calc" })).toThrow(/chave/);
    expect(() => scannerCommand(native, { ...p, serverUrl: "http://x & calc" })).toThrow(/endereço/);
    expect(() => scannerCommand(native, { ...p, branch: "b;rm -rf" })).toThrow(/branch/);
  });

  it("fora do Windows (ou com .exe), roda direto com a lista de argumentos", () => {
    expect(argvSpawnSpec("/usr/bin/sonar-scanner", ["-Da=b & c"], "linux")).toEqual({ command: "/usr/bin/sonar-scanner", args: ["-Da=b & c"], verbatim: false });
    expect(argvSpawnSpec("C:/d/docker.exe", ["run"], "win32")).toEqual({ command: "C:/d/docker.exe", args: ["run"], verbatim: false });
    expect(() => cmdEscapeArg("a\nb")).toThrow(/quebra de linha/);
  });

  it.runIf(process.platform === "win32")("um .cmd recebe cada argumento intacto, sem o cmd.exe executar nada", () => {
    const d = tmp();
    const log = join(d, "args.json");
    writeFileSync(join(d, "eco.js"), `require("fs").writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)))`);
    writeFileSync(join(d, "eco.cmd"), `@node "%~dp0eco.js" %*\r\n`);
    const nasty = ["a&echo PWNED>pwned.txt&", "%PATH%", '"aspas"', "^circ", "!x!", "com espaço", "barra\\", 'a\\"b', "(x)|y<z>", "**/a/**,b;c", ""];
    const spec = argvSpawnSpec(join(d, "eco.cmd"), nasty);
    const r = spawnSync(spec.command, spec.args, { cwd: d, windowsVerbatimArguments: spec.verbatim, windowsHide: true });
    expect(r.status).toBe(0);
    expect(JSON.parse(readFileSync(log, "utf8"))).toEqual(nasty);
    expect(existsSync(join(d, "pwned.txt"))).toBe(false);
  });

  it("uma chave maliciosa no repositório faz a verificação falhar sem rodar o scanner", async () => {
    const sq = await fakeSonar();
    const scanner = fakeScanner();
    const d = tmp();
    writeFileSync(join(d, "sonar-project.properties"), "sonar.projectKey=x&calc\n");
    const r = await runSonarAnalysis(base, d, { server: { url: sq.url, token: TOKEN }, find: scanner.find, timeoutMs: 30_000 });
    expect(r).toMatchObject({ ok: false, problems: [expect.stringContaining("inválida")] });
    expect(existsSync(scanner.log)).toBe(false);
    expect((await sonarBriefing({ url: sq.url, token: TOKEN }, d)).line).toMatch(/inválida/);
  });
});

describe("SonarQube: aba Segurança", () => {
  it("só as vulnerabilidades e os pontos a revisar; sem servidor, lança", async () => {
    const sq = await fakeSonar({
      issues: () => [
        { rule: "a", message: "sql", type: "VULNERABILITY" },
        { rule: "b", message: "nova api", impacts: [{ softwareQuality: "SECURITY", severity: "HIGH" }] },
        { rule: "c", message: "variável sem uso", type: "CODE_SMELL", impacts: [{ softwareQuality: "MAINTAINABILITY", severity: "LOW" }] },
      ],
      gate: "ERROR",
    });
    const r = await sonarSecurity({ url: sq.url, token: TOKEN }, tmp());
    expect(r.issues.map((i) => i.rule)).toEqual(["a", "b"]);
    expect(r.hotspots).toHaveLength(1);
    expect(r.gate).toBe("ERROR");
    expect(r.url.startsWith(`${sq.url}/project/issues?id=malha_`)).toBe(true);
    await expect(sonarSecurity({ url: "http://127.0.0.1:1", token: TOKEN }, tmp())).rejects.toThrow();
  });
});

describe("SonarQube: análise", () => {
  it("sem servidor, sem token ou sem scanner: pula dizendo o que falta", async () => {
    const scanner = fakeScanner();
    const run = (server: { url: string; token?: string }, find = scanner.find) => runSonarAnalysis(base, tmp(), { server, find, timeoutMs: 30_000 });
    expect(await run({ url: "http://127.0.0.1:1", token: TOKEN })).toMatchObject({ skipped: expect.stringContaining("ele está ligado?") });
    const sq = await fakeSonar();
    expect(await run({ url: sq.url })).toMatchObject({ skipped: expect.stringContaining("falta o token") });
    expect(await run({ url: sq.url, token: "errado" })).toMatchObject({ skipped: expect.stringContaining("recusou o token") });
    expect(await run({ url: sq.url, token: TOKEN }, () => null)).toMatchObject({ skipped: "sem o SonarScanner nem o Docker neste computador" });
    const starting = await fakeSonar({ status: "STARTING" });
    expect(await run({ url: starting.url, token: TOKEN })).toMatchObject({ skipped: expect.stringContaining("ainda não está pronto") });
    expect(await checkSonarServer({ url: sq.url, token: TOKEN })).toEqual({ ok: true, version: "26.10.0", edition: "community" });
  });

  it("analisa, espera o servidor e compara: problemas novos fazem piorar", async () => {
    let issues: unknown[] = [];
    const sq = await fakeSonar({ issues: () => issues });
    const scanner = fakeScanner();
    const cwd = tmp();
    const opts = { server: { url: sq.url, token: TOKEN }, find: scanner.find, timeoutMs: 30_000 };

    const before = await runSonarAnalysis(base, cwd, opts);
    expect(before).toMatchObject({ ok: true, metrics: { findings: 0 }, problems: [], sonar: { newIssues: 0, qualityGate: "OK" } });
    // O scanner recebe o token pelo ambiente, nunca pela linha de comando.
    const call = JSON.parse(readFileSync(scanner.log, "utf8")) as { args: string[]; token: string };
    expect(call.token).toBe(TOKEN);
    expect(before.command).not.toContain(TOKEN);
    expect(call.args).toContain("-Dsonar.scm.disabled=true");
    expect(sq.seen.find((s) => s.path.startsWith("/api/issues/search"))).toMatchObject({ auth: `Bearer ${TOKEN}` });
    expect(sq.seen.some((s) => s.path.startsWith("/api/ce/task?id=AYtask1"))).toBe(true);

    issues = [{ component: "k:ruim.js", line: 3, rule: "javascript:S3923", message: "Ramos iguais", severity: "MAJOR", creationDate: new Date().toISOString() }];
    const after = await runSonarAnalysis(base, cwd, opts);
    expect(after).toMatchObject({ ok: true, metrics: { findings: 1 }, sonar: { newIssues: 1 } });
    expect(after.problems).toEqual(["novo: ruim.js:3: [importante] Ramos iguais (javascript:S3923)"]);
    expect(checkLine(after, before)).toBe("✓ SonarQube: 1 achado, 1 novo (antes: nada encontrado) · piorou");
  });

  it("quality gate reprovado: a verificação falha", async () => {
    const sq = await fakeSonar({ gate: "ERROR", issues: () => [{ component: "k:a.js", message: "x", creationDate: "2020-01-01T00:00:00+0000" }] });
    const r = await runSonarAnalysis(base, tmp(), { server: { url: sq.url, token: TOKEN }, find: fakeScanner().find, timeoutMs: 30_000 });
    expect(r).toMatchObject({ ok: false, sonar: { qualityGate: "ERROR" } });
    expect(r.problems).toEqual(["o quality gate do SonarQube reprovou o projeto", "a.js: x"]);
  });

  it("com branches ligados, a análise vai para o branch e a API é consultada nele", async () => {
    const sq = await fakeSonar();
    const scanner = fakeScanner();
    await runSonarAnalysis(base, tmp(), { server: { url: sq.url, token: TOKEN, branches: true }, find: scanner.find, timeoutMs: 30_000, branch: "malha-abc" });
    const call = JSON.parse(readFileSync(scanner.log, "utf8")) as { args: string[] };
    expect(call.args).toContain("-Dsonar.branch.name=malha-abc");
    expect(sq.seen.find((s) => s.path.startsWith("/api/issues/search"))?.path).toContain("branch=malha-abc");
  });
});

describe("SonarQube para o agente", () => {
  const issue = (severity: string, msg: string) => ({ rule: "ts:S1", severity, component: "malha_p:src/a.ts", line: 3, message: msg });

  it("problemas em aberto, do mais grave, e o quality gate entram no pedido", async () => {
    const sq = await fakeSonar({ issues: () => [issue("CRITICAL", "Corrija isto"), issue("MINOR", "Detalhe")], gate: "ERROR" });
    const b = await sonarBriefing({ url: sq.url, token: TOKEN }, tmp());
    expect(b.issues).toBe(2);
    expect(b.line).toBe("SonarQube: 2 problemas em aberto (quality gate reprovado)");
    expect(b.text).toContain("- src/a.ts:3: [crítico] Corrija isto (ts:S1)");
    expect(b.text).toContain("sugere corrigir");
    expect(sq.seen.some((r) => r.path.includes("/api/issues/search") && r.path.includes("s=SEVERITY"))).toBe(true);
  });

  it("na revisão de uma mudança: só os problemas dos arquivos que mudaram", async () => {
    const other = { ...issue("BLOCKER", "Fora da mudança"), component: "malha_p:src/outro.ts" };
    const sq = await fakeSonar({ issues: () => [other, issue("CRITICAL", "Na mudança")], gate: "OK" });
    const b = await sonarBriefing({ url: sq.url, token: TOKEN }, tmp(), { files: ["src\\a.ts"] });
    expect(b.issues).toBe(1);
    expect(b.text).toContain("Na mudança");
    expect(b.text).not.toContain("Fora da mudança");
    expect(b.line).toBe("SonarQube: 1 problema nos arquivos que mudaram (2 no projeto, quality gate aprovado)");
    const none = await sonarBriefing({ url: sq.url, token: TOKEN }, tmp(), { files: ["README.md"] });
    expect(none.issues).toBe(0);
    expect(none.text).toContain("não aponta problemas em aberto nos arquivos que mudaram");
  });

  it("sem servidor, sem token ou sem problemas, o agente fica sabendo e segue", async () => {
    const off = await sonarBriefing({ url: "http://127.0.0.1:1" }, tmp());
    expect(off.text).toContain("Siga a tarefa sem ele");
    const sq = await fakeSonar({ issues: () => [] });
    expect((await sonarBriefing({ url: sq.url }, tmp())).line).toMatch(/indisponível: falta o token/);
    expect((await sonarBriefing({ url: sq.url, token: TOKEN }, tmp())).line).toBe("SonarQube: nenhum problema em aberto (quality gate aprovado)");
  });

  it("no pipeline: o agente com 'sonar' recebe a lista no pedido; sem 'sonar', nada muda", async () => {
    const sq = await fakeSonar({ issues: () => [issue("MAJOR", "Variável sem uso")] });
    const prompts: Record<string, string> = {};
    const graph = parseGraph({
      version: 1,
      id: "g",
      name: "g",
      entry: "a",
      nodes: [
        { id: "a", type: "agent", role: "dev", systemPrompt: "x", sonar: "issues" },
        { id: "b", type: "agent", role: "dev", systemPrompt: "x" },
      ],
      edges: [{ id: "e", from: "a", to: "b" }],
    });
    await runGraph({
      graph,
      task: "melhore",
      cwd: tmp(),
      sonar: { url: sq.url, token: TOKEN },
      runner: { run: async (req) => ((prompts[req.node.id] = req.prompt), { output: { text: "ok" }, text: "ok", costUsd: 0 }) },
    });
    expect(prompts.a).toContain("# SonarQube");
    expect(prompts.a).toContain("Variável sem uso");
    expect(prompts.b).not.toContain("SonarQube");
  });
});

describe("fila de análises do SonarQube", () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("uma por vez no mesmo servidor, na ordem em que chegaram", async () => {
    const log: string[] = [];
    const job = (name: string, ms: number) => async () => {
      log.push(`${name} começa`);
      await wait(ms);
      log.push(`${name} termina`);
      return name;
    };
    let waited = 0;
    const results = await Promise.all([
      inSonarQueue("http://s1", job("a", 40)),
      inSonarQueue("http://s1", job("b", 10), { onWait: () => waited++ }),
      inSonarQueue("http://s1", job("c", 10), { onWait: () => waited++ }),
    ]);
    expect(results).toEqual(["a", "b", "c"]);
    expect(log).toEqual(["a começa", "a termina", "b começa", "b termina", "c começa", "c termina"]);
    expect(waited).toBe(2);
  });

  it("servidores diferentes não esperam um pelo outro", async () => {
    const log: string[] = [];
    await Promise.all([
      inSonarQueue("http://s2", async () => (log.push("x começa"), await wait(30), log.push("x termina"))),
      inSonarQueue("http://s3", async () => (log.push("y começa"), await wait(5), log.push("y termina"))),
    ]);
    expect(log.slice(0, 2)).toEqual(["x começa", "y começa"]);
  });

  it("quem é cancelado esperando sai da fila sem travar quem vem depois; um erro também libera a fila", async () => {
    const ctl = new AbortController();
    const first = inSonarQueue("http://s4", async () => {
      await wait(30);
      throw new Error("scanner falhou");
    });
    const cancelled = inSonarQueue("http://s4", async () => "não devia rodar", { signal: ctl.signal });
    const third = inSonarQueue("http://s4", async () => "terceira");
    ctl.abort(new Error("execução cancelada"));
    await expect(cancelled).rejects.toThrow("execução cancelada");
    await expect(first).rejects.toThrow("scanner falhou");
    await expect(third).resolves.toBe("terceira");
  });

  it("vem ligada por padrão e desliga pela opção ou por MALHA_SONAR_QUEUE=0", () => {
    expect(resolveSonarServer(undefined, {}).queue).toBe(true);
    expect(resolveSonarServer({ url: "http://x", queue: false }, {}).queue).toBe(false);
    expect(resolveSonarServer(undefined, { MALHA_SONAR_QUEUE: "0" }).queue).toBe(false);
  });
});
