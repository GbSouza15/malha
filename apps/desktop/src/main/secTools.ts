import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SecNet } from "../shared/secAgent";
import { argvSpawnSpec } from "@malha/engine";
import { startRelay, ZAP_IMAGE } from "./security";

// As ferramentas do agente de segurança: uma imagem montada neste computador (versões fixas, conferidas pelo hash) e
// uma rede só dela. As que atacam o app ficam numa rede interna do Docker, sem saída: só alcançam uma "ponte" que leva
// ao app. Dentro do container, o app aparece no mesmo endereço que a pessoa usa (localhost:porta).

/** Muda quando o Dockerfile muda: a imagem antiga deixa de valer e a preparação monta a nova. */
export const TOOLS_IMAGE = "malha-seguranca:1";

const NUCLEI = { v: "3.11.1", sha: "ea63d4ae232808cd7c6bc00d0142428e231fab59dae01042246097d195835ab6" };
const FFUF = { v: "2.3.0", sha: "b2a3c725fcb9da175159682f54d6e9149f2905b00d84d155e7efc5d599975ceb" };
const GITLEAKS = { v: "8.30.1", sha: "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb" };
const OSV = { v: "2.7.1", sha: "fb7dab19a8bd9bbe5c3189f09d4b7ee1820c9553a23bac202648a56efd2f6ee8" };
const DALFOX = { v: "3.3.0", sha: "26e979d0f681d280fcf5121b7e59396c5c495c161ffddf411e4baec9fae8bcb4" };
const TESTSSL = { v: "3.2.5", commit: "4f17be931a9d60f3f987975aea8221f1a8eaf7aa" };
const WORDLIST = { tag: "2026.2", sha: "47fb86ca6fb3f97e5491161581900d6d99851fb16764eacddf16aa85617c956a" };

/**
 * O que roda antes de cada ferramenta: troca os marcadores do login pelo valor (que chega por variável de ambiente,
 * fora da linha de comando), tira cabeçalhos que ficaram vazios e liga o app (localhost:porta) à ponte.
 */
const ENTRY = String.raw`#!/usr/local/bin/python3
import os, socket, subprocess, sys, time
port = int(sys.argv[1]); args = sys.argv[2:]
allowed = {"nuclei","ffuf","sqlmap","dalfox","schemathesis","testssl.sh","semgrep","gitleaks","osv-scanner"}
if not args or args[0] not in allowed:
    sys.exit("ferramenta fora da lista")
cookie = os.environ.pop("MALHA_COOKIE", ""); auth = os.environ.pop("MALHA_AUTH", "")
def fill(a):
    a = a.replace("{{MALHA_COOKIE}}", cookie).replace("{{MALHA_AUTH}}", auth)
    return "\n".join(l for l in a.split("\n") if not l.rstrip().endswith(":"))
out = []
for a in args:
    v = fill(a) if "{{MALHA_" in a else a
    if v == "" and ("{{MALHA_" in a):
        if out and out[-1].startswith("-"): out.pop()
        continue
    out.append(v)
if port > 0:
    for fam, host in (("TCP4", "127.0.0.1"), ("TCP6", "[::1]")):
        subprocess.Popen(["socat", f"{fam}-LISTEN:{port},bind={host},fork,reuseaddr", "TCP:ponte:8080"], stderr=subprocess.DEVNULL)
    for _ in range(50):
        try:
            socket.create_connection(("127.0.0.1", port), 0.2).close(); break
        except OSError:
            time.sleep(0.1)
os.execvp(out[0], out)
`;

export function toolsDockerfile(): string {
  const gh = (repo: string, tag: string, file: string) => `https://github.com/${repo}/releases/download/${tag}/${file}`;
  const fetch = (url: string, out: string, sha: string) => `curl -fsSL -o ${out} ${url} && echo "${sha}  ${out}" | sha256sum -c -`;
  const entry = Buffer.from(ENTRY, "utf8").toString("base64");
  return [
    "FROM python:3.12-slim-bookworm",
    'LABEL org.malha.what="ferramentas do agente de seguranca"',
    "ENV PIP_NO_CACHE_DIR=1 PYTHONDONTWRITEBYTECODE=1 DEBIAN_FRONTEND=noninteractive",
    "RUN apt-get update && apt-get install -y --no-install-recommends socat curl ca-certificates unzip git bsdextrautils dnsutils procps openssl && rm -rf /var/lib/apt/lists/*",
    "RUN pip install semgrep==1.189.0 schemathesis==4.36.1 sqlmap==1.10.12",
    "WORKDIR /tmp/dl",
    `RUN ${fetch(gh("projectdiscovery/nuclei", `v${NUCLEI.v}`, `nuclei_${NUCLEI.v}_linux_amd64.zip`), "n.zip", NUCLEI.sha)} && unzip -q n.zip nuclei -d /usr/local/bin`,
    `RUN ${fetch(gh("ffuf/ffuf", `v${FFUF.v}`, `ffuf_${FFUF.v}_linux_amd64.tar.gz`), "f.tgz", FFUF.sha)} && tar -xzf f.tgz -C /usr/local/bin ffuf`,
    `RUN ${fetch(gh("gitleaks/gitleaks", `v${GITLEAKS.v}`, `gitleaks_${GITLEAKS.v}_linux_x64.tar.gz`), "g.tgz", GITLEAKS.sha)} && tar -xzf g.tgz -C /usr/local/bin gitleaks`,
    `RUN ${fetch(gh("google/osv-scanner", `v${OSV.v}`, "osv-scanner_linux_amd64"), "/usr/local/bin/osv-scanner", OSV.sha)} && chmod +x /usr/local/bin/osv-scanner`,
    `RUN ${fetch(gh("hahwul/dalfox", `v${DALFOX.v}`, `dalfox-v${DALFOX.v}-linux-x86_64-musl.tar.gz`), "d.tgz", DALFOX.sha)} && mkdir d && tar -xzf d.tgz -C d && find d -type f -name dalfox -exec install -m 755 {} /usr/local/bin/dalfox \\;`,
    `RUN git clone -q --depth 1 --branch v${TESTSSL.v} https://github.com/testssl/testssl.sh /opt/testssl && test "$(git -C /opt/testssl rev-parse HEAD)" = "${TESTSSL.commit}" && rm -rf /opt/testssl/.git && ln -s /opt/testssl/testssl.sh /usr/local/bin/testssl.sh`,
    `RUN mkdir -p /opt/listas && ${fetch(`https://raw.githubusercontent.com/danielmiessler/SecLists/${WORDLIST.tag}/Discovery/Web-Content/common.txt`, "/opt/listas/comum.txt", WORDLIST.sha)}`,
    // Sem -duc aqui: ele também desliga o download dos modelos. E a montagem falha se os modelos não vierem.
    "RUN nuclei -update-templates -silent && test -d /root/nuclei-templates/http && rm -rf /tmp/dl",
    `RUN echo ${entry} | base64 -d > /usr/local/bin/malha-run && chmod +x /usr/local/bin/malha-run`,
    "WORKDIR /tmp",
    "",
  ].join("\n");
}

function capture(docker: string, args: string[], o: { signal?: AbortSignal; input?: string; timeoutMs?: number; onLine?: (l: string) => void; maxBytes?: number } = {}): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const spec = argvSpawnSpec(docker, args);
    const child = spawn(spec.command, spec.args, { windowsHide: true, windowsVerbatimArguments: spec.verbatim });
    let out = "";
    let err = "";
    const max = o.maxBytes ?? 4_000_000;
    let last = "";
    const relay = (b: Buffer) => {
      if (!o.onLine) return;
      for (const l of b.toString().split(/\r?\n/)) {
        const t = l.trim();
        if (t && t !== last) o.onLine((last = t).slice(0, 300));
      }
    };
    child.stdout.on("data", (b: Buffer) => (out.length < max && (out += b.toString()), relay(b)));
    child.stderr.on("data", (b: Buffer) => (err.length < 200_000 && (err += b.toString()), relay(b)));
    const timer = o.timeoutMs ? setTimeout(() => child.kill(), o.timeoutMs) : null;
    o.signal?.addEventListener("abort", () => child.kill(), { once: true });
    child.on("error", (e) => (timer && clearTimeout(timer), reject(e)));
    child.on("close", (code) => (timer && clearTimeout(timer), resolve({ code, out, err })));
    if (o.input !== undefined) child.stdin.end(o.input);
    else child.stdin.end();
  });
}

const inspect = async (docker: string, image: string): Promise<{ created: string; sizeBytes: number } | null> => {
  const r = await capture(docker, ["image", "inspect", image, "--format", "{{.Created}}|{{.Size}}"]).catch(() => null);
  if (!r || r.code !== 0) return null;
  const [created, size] = r.out.trim().split("|");
  return { created: created ?? "", sizeBytes: Number(size) || 0 };
};

export interface ToolsImageState {
  docker: "missing" | "stopped" | "running";
  zap: { created: string; sizeBytes: number } | null;
  tools: { created: string; sizeBytes: number } | null;
}

export async function toolsImageState(docker: string | null | undefined, running: boolean): Promise<ToolsImageState> {
  if (!docker) return { docker: "missing", zap: null, tools: null };
  if (!running) return { docker: "stopped", zap: null, tools: null };
  const [zap, tools] = await Promise.all([inspect(docker, ZAP_IMAGE), inspect(docker, TOOLS_IMAGE)]);
  return { docker: "running", zap, tools };
}

export type PrepStep = "zap" | "tools";

/**
 * Prepara tudo de uma vez: baixa o ZAP (se faltar) e monta a imagem das outras ferramentas. O andamento vai por
 * `onStep` (qual etapa) e `onLine` (a última linha do Docker).
 */
export async function prepareTools(docker: string, o: { onStep(step: PrepStep, state: "run" | "ok"): void; onLine(line: string): void; signal?: AbortSignal; force?: boolean }): Promise<void> {
  if (o.force || !(await inspect(docker, ZAP_IMAGE))) {
    o.onStep("zap", "run");
    const r = await capture(docker, ["pull", ZAP_IMAGE], { signal: o.signal, onLine: o.onLine });
    if (o.signal?.aborted) throw new Error("preparação cancelada");
    if (r.code !== 0) throw new Error(`o Docker não conseguiu baixar o ZAP: ${(r.err || r.out).trim().split(/\r?\n/).slice(-1)[0] ?? ""}`);
  }
  o.onStep("zap", "ok");
  if (o.force || !(await inspect(docker, TOOLS_IMAGE))) {
    o.onStep("tools", "run");
    const r = await capture(docker, ["build", "--pull", "-t", TOOLS_IMAGE, "-"], { signal: o.signal, onLine: o.onLine, input: toolsDockerfile() });
    if (o.signal?.aborted) throw new Error("preparação cancelada");
    if (r.code !== 0) throw new Error(`o Docker não conseguiu montar as ferramentas: ${(r.err || r.out).trim().split(/\r?\n/).slice(-2).join(" · ")}`);
  }
  o.onStep("tools", "ok");
}

/** Apaga as duas imagens (libera o espaço; a próxima preparação baixa de novo). */
export async function removeTools(docker: string): Promise<void> {
  for (const image of [TOOLS_IMAGE, ZAP_IMAGE]) {
    const r = await capture(docker, ["rmi", image]);
    if (r.code !== 0 && !/No such image/i.test(r.err)) throw new Error(/image is being used|conflict/i.test(r.err) ? "uma ferramenta está rodando agora: espere o teste terminar" : `o Docker não conseguiu apagar ${image}`);
  }
}

export interface ToolRun {
  code: number | null;
  out: string;
  err: string;
  timedOut: boolean;
}

export interface Sandbox {
  /** Roda um comando de ferramenta (a primeira palavra é o nome dela) e devolve a saída. */
  run(argv: string[], o: { net: SecNet; timeoutMs: number; signal?: AbortSignal; login?: { cookie: string; auth: string } }): Promise<ToolRun>;
  close(): Promise<void>;
}

/** Tira o que sobrou de um teste anterior (o Malha fechou no meio). Só o que tem o nome do Malha. */
async function sweep(docker: string): Promise<void> {
  const ps = await capture(docker, ["ps", "-aq", "--filter", "name=malha-sec-"]).catch(() => null);
  const ids = ps?.out.split(/\s+/).filter(Boolean) ?? [];
  if (ids.length) await capture(docker, ["rm", "-f", ...ids]).catch(() => null);
  const nets = await capture(docker, ["network", "ls", "-q", "--filter", "name=malha-sec-"]).catch(() => null);
  const nids = nets?.out.split(/\s+/).filter(Boolean) ?? [];
  if (nids.length) await capture(docker, ["network", "rm", ...nids]).catch(() => null);
}

/**
 * A rede do teste: uma rede interna (sem saída) e a ponte, o único container que alcança o app (por uma ponte TCP
 * neste computador, que repassa ao app onde ele escutar). O que lê o código roda sem rede (ou com internet, para baixar
 * regras e a lista pública de falhas), sem alcançar o app.
 */
export async function openSandbox(docker: string, appUrl: string, codeDir: string): Promise<Sandbox> {
  await sweep(docker);
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const net = `malha-sec-${id}`;
  const bridgeName = `malha-sec-ponte-${id}`;
  const relay = await startRelay(appUrl);
  const u = new URL(appUrl);
  const appPort = Number(u.port || (u.protocol === "https:" ? 443 : 80));
  const live = new Set<string>();
  const must = async (args: string[], what: string) => {
    const r = await capture(docker, args);
    if (r.code !== 0) throw new Error(`${what}: ${(r.err || r.out).trim().split(/\r?\n/).slice(-1)[0] ?? ""}`);
  };
  try {
    await must(["network", "create", "--internal", "--label", "org.malha=seguranca", net], "o Docker não criou a rede do teste");
    await must(["run", "-d", "--rm", "--name", bridgeName, "--label", "org.malha=seguranca", "--add-host", "host.docker.internal:host-gateway", "--memory", "128m", "--entrypoint", "socat", TOOLS_IMAGE, "TCP-LISTEN:8080,fork,reuseaddr", `TCP:host.docker.internal:${relay.port}`], "o Docker não subiu a ponte do teste");
    await must(["network", "connect", "--alias", "ponte", net, bridgeName], "o Docker não ligou a ponte à rede do teste");
  } catch (err) {
    await capture(docker, ["rm", "-f", bridgeName]).catch(() => null);
    await capture(docker, ["network", "rm", net]).catch(() => null);
    relay.close();
    throw err;
  }
  let n = 0;
  return {
    async run(argv, o) {
      const name = `malha-sec-${id}-${++n}`;
      live.add(name);
      const envDir = mkdtempSync(join(tmpdir(), "malha-sec-"));
      const envFile = join(envDir, "login.env");
      // O login vai num arquivo de variáveis (apagado no fim), nunca na linha de comando.
      writeFileSync(envFile, o.login ? `MALHA_COOKIE=${o.login.cookie.replace(/[\r\n]/g, "")}\nMALHA_AUTH=${o.login.auth.replace(/[\r\n]/g, "")}\n` : "", "utf8");
      const network = o.net === "app" ? ["--network", net] : o.net === "none" ? ["--network", "none"] : [];
      const args = [
        "run", "--rm", "--name", name, "--label", "org.malha=seguranca", ...network,
        "--memory", "2g", "--pids-limit", "512", "--security-opt", "no-new-privileges",
        "-v", `${codeDir}:/src:ro`, "--env-file", envFile, "--entrypoint", "malha-run", TOOLS_IMAGE,
        String(o.net === "app" ? appPort : 0), ...argv,
      ];
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        void capture(docker, ["rm", "-f", name]).catch(() => null);
      }, o.timeoutMs);
      const stop = () => void capture(docker, ["rm", "-f", name]).catch(() => null);
      o.signal?.addEventListener("abort", stop, { once: true });
      try {
        const r = await capture(docker, args, { signal: o.signal });
        return { ...r, timedOut };
      } finally {
        clearTimeout(timer);
        o.signal?.removeEventListener("abort", stop);
        live.delete(name);
        rmSync(envDir, { recursive: true, force: true });
      }
    },
    async close() {
      if (live.size) await capture(docker, ["rm", "-f", ...live]).catch(() => null);
      await capture(docker, ["rm", "-f", bridgeName]).catch(() => null);
      await capture(docker, ["network", "rm", net]).catch(() => null);
      relay.close();
    },
  };
}
