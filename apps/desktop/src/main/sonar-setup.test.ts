import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { generateSonarToken, parseContainers, sonarServerStatus } from "./sonar-setup";

const servers: Array<ReturnType<typeof createServer>> = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

async function fake(handler: Parameters<typeof createServer>[1]) {
  const s = createServer(handler).listen(0, "127.0.0.1");
  servers.push(s);
  await new Promise((r) => s.once("listening", r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}

describe("assistente do SonarQube", () => {
  it("acha o container do app (ou o nome antigo)", () => {
    expect(parseContainers("outro|running\nmalha-sonarqube|exited\n")).toEqual({ name: "malha-sonarqube", state: "stopped" });
    expect(parseContainers("sonarqube|running")).toEqual({ name: "sonarqube", state: "running" });
    expect(parseContainers("malha-sonarqube|running|Up 3 hours\n")).toEqual({ name: "malha-sonarqube", state: "running", status: "Up 3 hours" });
    expect(parseContainers("postgres|running")).toBeNull();
  });

  it("estado do servidor: fora do ar, iniciando, pronto", async () => {
    expect((await sonarServerStatus("http://127.0.0.1:1")).state).toBe("down");
    let status = "STARTING";
    const url = await fake((_, res) => res.end(JSON.stringify({ status, version: "26.10" })));
    expect(await sonarServerStatus(url)).toEqual({ state: "starting", detail: "STARTING" });
    status = "UP";
    expect(await sonarServerStatus(url)).toEqual({ state: "up", version: "26.10" });
  });

  it("gera o token com login e senha (só nesta chamada) e explica quando a senha está errada", async () => {
    let seen: { auth?: string; body?: string } = {};
    const url = await fake((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        seen = { auth: req.headers.authorization, body };
        if (req.headers.authorization !== "Basic " + Buffer.from("admin:certa").toString("base64")) {
          res.writeHead(401);
          return res.end();
        }
        res.end(JSON.stringify({ token: "squ_novo" }));
      });
    });
    expect(await generateSonarToken(url, "admin", "certa", new Date("2026-11-10T12:30:00Z"))).toBe("squ_novo");
    expect(seen.body).toBe("name=malha-202611101230&type=USER_TOKEN");
    await expect(generateSonarToken(url, "admin", "errada")).rejects.toThrow(/login ou senha errados/);
  });
});
