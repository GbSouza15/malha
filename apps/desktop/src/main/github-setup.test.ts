import { describe, expect, it } from "vitest";
import { parseAuthStatus, parseDeviceCode } from "./github-setup";

describe("assistente do GitHub", () => {
  it("lê a conta do gh auth status (formato novo e antigo) e reconhece quando não há login", () => {
    expect(parseAuthStatus("github.com\n  ✓ Logged in to github.com account octocat (keyring)\n  - Active account: true")).toBe("octocat");
    expect(parseAuthStatus("github.com\n  ✓ Logged in to github.com as ana-souza (oauth_token)")).toBe("ana-souza");
    expect(parseAuthStatus("You are not logged into any GitHub hosts. To log in, run: gh auth login")).toBeNull();
  });
  it("acha o código de uso único do login pelo navegador", () => {
    expect(parseDeviceCode("! First copy your one-time code: 1a2b-3C4D\nPress Enter to open https://github.com/login/device in your browser...")).toBe("1A2B-3C4D");
    expect(parseDeviceCode("nada aqui")).toBeNull();
  });
});
