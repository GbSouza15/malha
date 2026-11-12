import { describe, expect, it } from "vitest";
import { effectiveLimits, FREE_LIMITS, generateLicenseKeys, signLicense, verifyLicense, type LicensePayload } from "./index.js";

const keys = generateLicenseKeys();
const NOW = Date.UTC(2026, 9, 29, 12);
const payload = (over: Partial<LicensePayload> = {}): LicensePayload => ({
  v: 1,
  sub: "u1",
  email: "a@b.co",
  plan: "pro",
  planName: "Pro",
  limits: { maxCloudGraphs: 100, maxParallelBranches: 16, maxNodesPerGraph: 200 },
  iat: NOW / 1000,
  exp: NOW / 1000 + 3600,
  ...over,
});

describe("licença assinada", () => {
  it("assina e confere", () => {
    const token = signLicense(payload(), keys.privateKeyPem);
    expect(verifyLicense(token, keys.publicKey, NOW)).toEqual({ ok: true, payload: payload() });
  });

  it("recusa alteração do conteúdo (trocar o plano não passa)", () => {
    const [p, body, sig] = signLicense(payload({ plan: "free" }), keys.privateKeyPem).split(".") as [string, string, string];
    const forged = Buffer.from(
      JSON.stringify(payload({ plan: "enterprise", limits: { maxCloudGraphs: 1e9, maxParallelBranches: 1e9, maxNodesPerGraph: 1e9 } })),
    ).toString("base64url");
    expect(verifyLicense(`${p}.${forged}.${sig}`, keys.publicKey, NOW)).toEqual({ ok: false, reason: "signature" });
    expect(verifyLicense(`${p}.${body}.${sig}`, keys.publicKey, NOW).ok).toBe(true);
  });

  it("recusa licença assinada por outra chave", () => {
    const token = signLicense(payload(), generateLicenseKeys().privateKeyPem);
    expect(verifyLicense(token, keys.publicKey, NOW)).toEqual({ ok: false, reason: "signature" });
  });

  it("expirada: assinatura boa, prazo vencido (devolve o conteúdo para a interface explicar)", () => {
    const token = signLicense(payload({ exp: NOW / 1000 - 1 }), keys.privateKeyPem);
    const res = verifyLicense(token, keys.publicKey, NOW);
    expect(res).toMatchObject({ ok: false, reason: "expired" });
    expect(res.ok ? null : res.payload?.plan).toBe("pro");
  });

  it("lixo e formatos errados não derrubam", () => {
    for (const t of ["", "x", "a.b", "malha1.x.y.z", "malha2.AAAA.BBBB"]) {
      expect(verifyLicense(t, keys.publicKey, NOW)).toMatchObject({ ok: false, reason: "format" });
    }
    expect(verifyLicense("malha1.AAAA.BBBB", keys.publicKey, NOW)).toMatchObject({ ok: false });
    expect(verifyLicense(signLicense(payload(), keys.privateKeyPem), "nao-e-chave", NOW)).toEqual({ ok: false, reason: "signature" });
  });

  it("conteúdo assinado mas com formato inesperado é 'invalid'", () => {
    const bad = { v: 1, sub: "u", email: "e", plan: "p", planName: "P", iat: 1, exp: NOW / 1000 + 10 } as unknown as LicensePayload; // sem limits
    expect(verifyLicense(signLicense(bad, keys.privateKeyPem), keys.publicKey, NOW)).toEqual({ ok: false, reason: "invalid" });
  });

  it("limites efetivos: os da licença válida; sem ela, os gratuitos", () => {
    const ok = verifyLicense(signLicense(payload(), keys.privateKeyPem), keys.publicKey, NOW);
    expect(effectiveLimits(ok).maxCloudGraphs).toBe(100);
    expect(effectiveLimits(null)).toEqual(FREE_LIMITS);
    expect(effectiveLimits({ ok: false, reason: "expired", payload: payload() })).toEqual(FREE_LIMITS);
  });
});
