import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { signLicense, verifyLicense } from "@malha/license";
import { grant, keygen, PRIVATE_KEY_FILE, readPrivateKey } from "./admin.js";
import { Db } from "./db.js";
import { DEFAULT_PLANS, loadPlans, Plans } from "./plans.js";
import { RateLimiter } from "./ratelimit.js";
import { hashPassword, verifyPassword } from "./password.js";
import { writeFileSync } from "node:fs";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "malha-srv-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("keygen", () => {
  it("gera um par que assina e confere, e não sobrescreve sem --force", () => {
    const { publicKey } = keygen(dir);
    const pem = readPrivateKey(dir);
    expect(pem).toContain("PRIVATE KEY");
    const token = signLicense(
      { v: 1, sub: "u", email: "e@x.co", plan: "free", planName: "G", limits: { maxCloudGraphs: 1, maxParallelBranches: 1, maxNodesPerGraph: 1 }, iat: 1, exp: 2_000_000_000 },
      pem,
    );
    expect(verifyLicense(token, publicKey, 1000).ok).toBe(true);

    const before = readFileSync(join(dir, PRIVATE_KEY_FILE), "utf8");
    expect(() => keygen(dir)).toThrow(/já existe/);
    expect(readFileSync(join(dir, PRIVATE_KEY_FILE), "utf8")).toBe(before);
    expect(keygen(dir, true).publicKey).not.toBe(publicKey);
  });

  it("sem chave, o servidor não sobe (mensagem manda rodar keygen)", () => {
    expect(() => readPrivateKey(dir)).toThrow(/keygen/);
  });

  it.skipIf(process.platform === "win32")("a chave privada só é legível pelo dono", () => {
    keygen(dir);
    expect(statSync(join(dir, PRIVATE_KEY_FILE)).mode & 0o077).toBe(0);
  });
});

describe("grant", () => {
  const plans = new Plans();
  it("concede plano com prazo, e free zera o vencimento", async () => {
    const db = new Db(":memory:");
    db.createUser({ id: "1", email: "a@x.co", passHash: await hashPassword("senha-bem-longa"), now: "2026-01-01T00:00:00.000Z" });
    const now = new Date("2026-10-29T00:00:00Z");
    expect(grant(db, plans, "A@X.co", "pro", 30, now).expiresAt).toBe("2026-11-28T00:00:00.000Z");
    expect(db.userByEmail("a@x.co")).toMatchObject({ plan: "pro", planExpiresAt: "2026-11-28T00:00:00.000Z" });
    expect(grant(db, plans, "a@x.co", "pro").expiresAt).toBeNull();
    expect(grant(db, plans, "a@x.co", "free", 30).expiresAt).toBeNull();
    expect(db.userByEmail("a@x.co")?.plan).toBe("free");
    db.close();
  });

  it("recusa plano desconhecido, conta inexistente e prazo inválido", () => {
    const db = new Db(":memory:");
    expect(() => grant(db, plans, "a@x.co", "ouro")).toThrow(/desconhecido/);
    expect(() => grant(db, plans, "a@x.co", "pro")).toThrow(/Não há conta/);
    expect(() => grant(db, plans, "a@x.co", "pro", -1)).toThrow(/--days/);
    db.close();
  });
});

describe("planos", () => {
  it("o padrão tem gratuito e pro", () => {
    expect(DEFAULT_PLANS.map((p) => p.id)).toEqual(["free", "pro"]);
  });

  it("lê um arquivo de planos e recusa formato errado", () => {
    const f = join(dir, "plans.json");
    const ok = [{ id: "free", name: "Grátis", limits: { maxCloudGraphs: 1, maxParallelBranches: 1, maxNodesPerGraph: 5 } }];
    writeFileSync(f, JSON.stringify(ok));
    expect(loadPlans(f)[0]?.limits.maxNodesPerGraph).toBe(5);

    const bad = (v: unknown, re: RegExp) => {
      writeFileSync(f, JSON.stringify(v));
      expect(() => loadPlans(f)).toThrow(re);
    };
    bad({}, /lista/);
    bad([{ ...ok[0], id: "Free Plan!" }], /id inválido/);
    bad([{ ...ok[0], limits: { ...ok[0]!.limits, maxCloudGraphs: -1 } }], /maxCloudGraphs/);
    bad([{ ...ok[0], limits: { maxCloudGraphs: 1 } }], /maxParallelBranches/);
    bad([ok[0], ok[0]], /repetidos/);
    bad([{ ...ok[0], id: "pro" }], /free/);
  });

  it("plano que sumiu do arquivo cai no gratuito", () => {
    const plans = new Plans();
    expect(plans.effective("enterprise-antigo", null).id).toBe("free");
  });
});

describe("senha", () => {
  it("hash com parâmetros embutidos, salt único, confere certo e recusa errado ou hash corrompido", async () => {
    const h1 = await hashPassword("senha-bem-longa");
    const h2 = await hashPassword("senha-bem-longa");
    expect(h1).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(h1).not.toBe(h2);
    expect(await verifyPassword("senha-bem-longa", h1)).toBe(true);
    expect(await verifyPassword("senha-bem-longa!", h1)).toBe(false);
    expect(await verifyPassword("senha-bem-longa", "scrypt$1$2")).toBe(false);
    expect(await verifyPassword("senha-bem-longa", "md5$abc")).toBe(false);
  });
});

describe("limitador", () => {
  it("bloqueia ao passar do máximo e libera quando a janela passa", () => {
    let t = 0;
    const rl = new RateLimiter(2, 1000, () => t);
    expect(rl.retryAfter("k")).toBe(0);
    rl.record("k");
    rl.record("k");
    expect(rl.retryAfter("k")).toBe(1);
    t = 1001;
    expect(rl.retryAfter("k")).toBe(0);
  });
});
