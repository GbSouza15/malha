import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ActionRegistry, type ActionRunInfo, type FetchLike } from "./actions";
import { BUILTIN_ACTIONS } from "../shared/actions";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// Cofre de mentira: "cifra" invertendo o texto, para ver que o arquivo não guarda o valor puro
const codec = { isAvailable: () => true, encrypt: (s: string) => Buffer.from([...s].reverse().join("")), decrypt: (b: Buffer) => [...b.toString()].reverse().join("") };

function setup(reply: { status: number; body: string } = { status: 200, body: '{"id":"99","channel_id":"5"}' }) {
  const dir = mkdtempSync(join(tmpdir(), "malha-acoes-"));
  dirs.push(dir);
  const calls: { url: string; init: Parameters<FetchLike>[1] }[] = [];
  const runs: ActionRunInfo[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return { status: reply.status, ok: reply.status >= 200 && reply.status < 300, text: async () => reply.body };
  };
  const reg = new ActionRegistry(dir, codec, { fetch, onRun: (i) => runs.push(i) });
  return { reg, calls, runs, file: join(dir, "actions.json") };
}
const discord = BUILTIN_ACTIONS.find((a) => a.id === "discord-mensagem")!;
const HOOK = "https://discord.com/api/webhooks/123/token-secreto";

describe("ActionRegistry", () => {
  it("instala, guarda a credencial cifrada e diz o que falta", () => {
    const { reg, file } = setup();
    expect(reg.install(discord).missing).toEqual(["webhook"]);
    expect(reg.setCredentials("discord-mensagem", { webhook: HOOK }).missing).toEqual([]);
    expect(readFileSync(file, "utf8")).not.toContain("token-secreto");
    expect(JSON.stringify(reg.list())).not.toContain("token-secreto");
    // vazio mantém o que estava
    expect(reg.setCredentials("discord-mensagem", { webhook: "" }).missing).toEqual([]);
    expect(() => reg.setCredentials("discord-mensagem", { webhook: "https://evil.com/x" })).toThrow(/precisa começar/);
  });

  it("roda: manda o pedido certo, sem seguir redirecionamento, e devolve as saídas", async () => {
    const { reg, calls, runs } = setup();
    reg.install(discord);
    reg.setCredentials("discord-mensagem", { webhook: HOOK });
    const r = await reg.run("discord-mensagem", { texto: "deploy feito" });
    expect(r).toMatchObject({ ok: true, status: 200, outputs: { id: "99", canal: "5" } });
    expect(calls[0]!.url).toBe(`${HOOK}?wait=true`);
    expect(calls[0]!.init.redirect).toBe("manual");
    expect(JSON.parse(calls[0]!.init.body!)).toEqual({ content: "deploy feito" });
    expect(runs[0]).toMatchObject({ by: "test", result: { ok: true } });
  });

  it("redirecionamento para; credencial ecoada some da resposta", async () => {
    const r1 = setup({ status: 302, body: "" });
    r1.reg.install(discord);
    r1.reg.setCredentials("discord-mensagem", { webhook: HOOK });
    await expect(r1.reg.run("discord-mensagem", { texto: "a" })).rejects.toThrow(/redirecionamento/);
    expect(r1.runs[0]?.error).toMatch(/redirecionamento/);

    const r2 = setup({ status: 400, body: `erro com ${HOOK}` });
    r2.reg.install(discord);
    r2.reg.setCredentials("discord-mensagem", { webhook: HOOK });
    const r = await r2.reg.run("discord-mensagem", { texto: "a" });
    expect(r.ok).toBe(false);
    expect(r.body).toBe("erro com •••");
  });

  it("atualizar para outros endereços descarta as credenciais", () => {
    const { reg } = setup();
    reg.install(discord);
    reg.setCredentials("discord-mensagem", { webhook: HOOK });
    expect(reg.install({ ...discord, version: "1.0.1" }).missing).toEqual([]);
    const moved = { ...discord, hosts: ["discordapp.com"], credentials: [{ ...discord.credentials[0]!, prefix: "https://discordapp.com/api/webhooks/" }] };
    expect(reg.install(moved).missing).toEqual(["webhook"]);
  });

  it("como ferramenta: pede confirmação com o conteúdo, e sem quem confirme não roda", async () => {
    const { reg, calls } = setup();
    reg.install(discord);
    expect(() => reg.tools(["discord-mensagem"], undefined)).toThrow(/precisa de webhook/);
    reg.setCredentials("discord-mensagem", { webhook: HOOK });
    expect(() => reg.tools(["nada"], undefined)).toThrow(/foi apagada/);

    const asked: string[] = [];
    const [tool] = reg.tools(["discord-mensagem"], async (a) => (asked.push(a.detail), false));
    expect(tool!.name).toBe("acao_discord_mensagem");
    expect(tool!.params?.map((p) => p.name)).toEqual(["texto", "nome"]);
    expect(await tool!.run(JSON.stringify({ texto: "oi" }))).toMatch(/não confirmou/);
    expect(asked[0]).toBe("Discord: mandar mensagem → discord.com\nMensagem: oi");
    expect(calls).toHaveLength(0);

    const [noAsk] = reg.tools(["discord-mensagem"], undefined);
    expect(await noAsk!.run(JSON.stringify({ texto: "oi" }))).toMatch(/não há quem confirme/);

    const [yes] = reg.tools(["discord-mensagem"], async () => true);
    expect(await yes!.run(JSON.stringify({ texto: "oi" }))).toBe('Feito (HTTP 200).\nSaídas: {"id":"99","canal":"5"}');
    expect(await yes!.run(JSON.stringify({}))).toMatch(/falta o campo texto/);

    reg.setConfirm("discord-mensagem", false);
    const [free] = reg.tools(["discord-mensagem"], undefined);
    expect(await free!.run(JSON.stringify({ texto: "sem perguntar" }))).toMatch(/^Feito/);
    expect(calls).toHaveLength(2);
  });
});
