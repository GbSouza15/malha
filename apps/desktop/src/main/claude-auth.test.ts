import { describe, expect, it } from "vitest";
import { isLoginError } from "../shared/claudeLogin";
import { parseAuthStatus, parseLoginUrl, sendLoginCode } from "./claude-auth";

describe("login do Claude Code", () => {
  it("lê o claude auth status (logado e não logado)", () => {
    expect(parseAuthStatus('{\n  "loggedIn": true,\n  "authMethod": "claude.ai",\n  "subscriptionType": "max"\n}')).toEqual({ loggedIn: true, method: "claude.ai", plan: "max" });
    expect(parseAuthStatus('{ "loggedIn": false, "authMethod": "none" }')).toEqual({ loggedIn: false, method: null, plan: null });
    // Aviso antes do JSON, ou nada legível
    expect(parseAuthStatus('aviso qualquer\n{ "loggedIn": true }')).toMatchObject({ loggedIn: true });
    expect(parseAuthStatus("comando desconhecido")).toBeNull();
    expect(parseAuthStatus('{ "loggedIn": "sim" }')).toBeNull();
  });

  it("acha o link de login, só se for da Anthropic", () => {
    const out = "Opening browser to sign in…\nIf the browser didn't open, visit: https://claude.com/cai/oauth/authorize?code=true&client_id=x&state=y\nPaste code here if prompted > ";
    expect(parseLoginUrl(out)).toBe("https://claude.com/cai/oauth/authorize?code=true&client_id=x&state=y");
    expect(parseLoginUrl("visit: https://evil.example.com/oauth/authorize?x=1")).toBeNull();
    expect(parseLoginUrl("visit: https://claude.ai/docs")).toBeNull();
    expect(parseLoginUrl("nada aqui")).toBeNull();
  });

  it("reconhece os erros de login (CLI, SDK) e ignora os outros", () => {
    expect(isLoginError("Failed to authenticate: OAuth session expired and could not be refreshed")).toBe(true);
    expect(isLoginError("claude terminou com error: Not logged in · Please run /login")).toBe(true);
    expect(isLoginError("O login do Claude Code expirou ou não foi feito. Entre de novo.")).toBe(true);
    expect(isLoginError("o agente atingiu o limite de 10 turnos")).toBe(false);
    expect(isLoginError(null)).toBe(false);
  });

  it("sem login em andamento, colar o código é um erro claro", () => {
    expect(() => sendLoginCode("abc123defg")).toThrow(/não há um login em andamento/);
  });
});
