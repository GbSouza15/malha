import { describe, expect, it } from "vitest";
import { appUrl, AUTH_MARK, askText, COOKIE_MARK, curlFor, planHttp, planTool, readRound, redactSecrets, reportMarkdown, summarizeTool, type SecAction, type SecTest, freshItems } from "./secAgent";

const ORIGIN = "http://localhost:5080";

const action = (over: Partial<SecAction>): SecAction => ({
  tipo: "http",
  metodo: "GET",
  caminho: "/",
  como: "anonimo",
  corpo: "",
  cabecalhos: "",
  ferramenta: "",
  alvos: [],
  parametro: "",
  codigo: "",
  estado: "",
  gravidade: "",
  titulo: "",
  texto: "",
  onde: "",
  corrigir: "",
  prova: "",
  motivo: "",
  ...over,
});

describe("appUrl", () => {
  it("fica sempre no app do projeto", () => {
    expect(appUrl(ORIGIN, "/api/x?y=1", []).ok).toBe(true);
    expect(appUrl(ORIGIN, "//evil.com/x", []).ok).toBe(false);
    expect(appUrl(ORIGIN, "http://evil.com/", []).ok).toBe(false);
    expect(appUrl(ORIGIN, "api/x", []).ok).toBe(false);
    expect(appUrl(ORIGIN, "/a\\b", []).ok).toBe(false);
    expect(appUrl(ORIGIN, "/a b", []).ok).toBe(false);
  });

  it("recusa o que está em Nunca atacar, inclusive escondido com %", () => {
    const never = ["/api/pagamentos/**", "/logout"];
    expect(appUrl(ORIGIN, "/api/pagamentos/1/estorno", never).ok).toBe(false);
    expect(appUrl(ORIGIN, "/api/%70agamentos/1", never).ok).toBe(false);
    expect(appUrl(ORIGIN, "/logout?x=1", never).ok).toBe(false);
    expect(appUrl(ORIGIN, "/api/pedidos/1", never).ok).toBe(true);
  });
});

describe("planHttp", () => {
  const ctx = { origin: ORIGIN, never: [], users: ["A" as const] };

  it("marca o que muda dados e tira cabeçalhos de login quando é um usuário de teste", () => {
    const r = planHttp(action({ metodo: "DELETE", caminho: "/api/x/1", como: "A", cabecalhos: "Cookie: a=b\nX-Teste: 1\nHost: evil" }), ctx);
    expect(r.ok && r.plan.writes).toBe(true);
    expect(r.ok && r.plan.headers).toEqual([["X-Teste", "1"]]);
  });

  it("deixa um login forjado só como visitante", () => {
    const r = planHttp(action({ como: "anonimo", cabecalhos: "Authorization: Bearer forjado" }), ctx);
    expect(r.ok && r.plan.headers).toEqual([["Authorization", "Bearer forjado"]]);
  });

  it("recusa usuário que não entrou e método estranho", () => {
    expect(planHttp(action({ como: "B" }), ctx).ok).toBe(false);
    expect(planHttp(action({ metodo: "TRACE" }), ctx).ok).toBe(false);
  });
});

describe("planTool", () => {
  const full = { origin: ORIGIN, never: ["/api/pagamentos/**"], mode: "full" as const, login: true };

  it("o teste leve não roda o que ataca", () => {
    for (const ferramenta of ["sqlmap", "dalfox", "schemathesis"]) expect(planTool(action({ tipo: "ferramenta", ferramenta, alvos: ["/a?b=1"] }), { ...full, mode: "light", api: { file: "openapi.json" } }).ok).toBe(false);
    expect(planTool(action({ tipo: "ferramenta", ferramenta: "zap", parametro: "ativo" }), { ...full, mode: "light" }).ok).toBe(false);
    expect(planTool(action({ tipo: "ferramenta", ferramenta: "nuclei" }), { ...full, mode: "light" }).ok).toBe(true);
  });

  it("o sqlmap roda um comando por caminho, pede antes e leva o login por marcador", () => {
    const r = planTool(action({ tipo: "ferramenta", ferramenta: "sqlmap", alvos: ["/api/produtos?busca=1", "/api/clientes?nome=a"] }), full);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.ask).toBe("sqlmap");
    expect(r.plan.runs).toHaveLength(2);
    expect(r.plan.runs[0]).toContain(`${ORIGIN}/api/produtos?busca=1`);
    expect(r.plan.runs[0]!.join(" ")).toContain(COOKIE_MARK);
    expect(r.plan.runs[0]!.join(" ")).not.toMatch(/eyJ|senha/);
  });

  it("recusa alvo em Nunca atacar ou de outro host", () => {
    expect(planTool(action({ tipo: "ferramenta", ferramenta: "dalfox", alvos: ["/api/pagamentos/1?x=1"] }), full).ok).toBe(false);
    expect(planTool(action({ tipo: "ferramenta", ferramenta: "dalfox", alvos: ["http://evil.com/?q=1"] }), full).ok).toBe(false);
  });

  it("o que lê o código não alcança o app", () => {
    const g = planTool(action({ tipo: "ferramenta", ferramenta: "gitleaks" }), full);
    expect(g.ok && g.plan.net).toBe("none");
    const n = planTool(action({ tipo: "ferramenta", ferramenta: "nuclei" }), full);
    expect(n.ok && n.plan.net).toBe("app");
    expect(n.ok && n.plan.runs[0]).toContain(`Authorization: ${AUTH_MARK}`);
  });

  it("schemathesis precisa do OpenAPI e deixa Nunca atacar de fora", () => {
    expect(planTool(action({ tipo: "ferramenta", ferramenta: "schemathesis" }), full).ok).toBe(false);
    const r = planTool(action({ tipo: "ferramenta", ferramenta: "schemathesis" }), { ...full, api: { file: "docs/openapi.yaml" } });
    expect(r.ok && r.plan.runs[0]).toContain("/src/docs/openapi.yaml");
    expect(r.ok && r.plan.runs[0]).toContain("--exclude-path-regex");
  });

  it("testssl só com HTTPS e ferramenta desconhecida é recusada", () => {
    expect(planTool(action({ tipo: "ferramenta", ferramenta: "testssl" }), full).ok).toBe(false);
    expect(planTool(action({ tipo: "ferramenta", ferramenta: "nmap" }), full).ok).toBe(false);
  });
});

describe("o que sai do Malha", () => {
  it("o comando para repetir não leva o login", () => {
    const c = curlFor({ method: "GET", url: new URL(`${ORIGIN}/api/arquivos/1`), as: "B", headers: [], body: undefined });
    expect(c).toContain("<sessão do Usuário B>");
    expect(c).toContain("'http://localhost:5080/api/arquivos/1'");
  });

  it("tira tokens e valores de cookie", () => {
    const t = redactSecrets("Set-Cookie: sid=abc123; HttpOnly\nauthorization: Bearer xyz\n{\"token\":\"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.c2lnbmF0dXJlMTIz\"}");
    expect(t).not.toMatch(/abc123|xyz|eyJhbGci/);
  });

  it("a pergunta diz quantos pedidos e o host", () => {
    const a = askText("sqlmap", { host: "localhost:5080", targets: ["a", "b"], estimate: 440, never: 1 });
    expect(a.title).toContain("2 rotas");
    expect(a.detail).toContain("localhost:5080");
    expect(a.detail).toContain("Nunca atacar");
  });
});

describe("readRound", () => {
  it("limpa a resposta da IA e corta ações demais", () => {
    const r = readRound({ mensagem: "oi", fim: false, acoes: [...Array(9)].map(() => ({ tipo: "http", metodo: "get", caminho: "/x", alvos: ["/a", 3] })).concat([{ tipo: "rm -rf" } as never]) });
    expect(r.acoes).toHaveLength(6);
    expect(r.acoes[0]!.metodo).toBe("GET");
    expect(r.acoes[0]!.alvos).toEqual(["/a"]);
    expect(readRound(null)).toEqual({ mensagem: "", acoes: [], fim: false });
  });
});

describe("summarizeTool", () => {
  it("resume nuclei e semgrep", () => {
    const n = summarizeTool("nuclei", '{"template-id":"missing-csp","info":{"name":"CSP ausente","severity":"low"},"matched-at":"http://localhost:5080/"}\n', 0);
    expect(n).toContain("[low] CSP ausente");
    const s = summarizeTool("semgrep", JSON.stringify({ results: [{ check_id: "a.b.sqli", path: "/src/api/x.cs", start: { line: 12 }, extra: { severity: "ERROR", message: "SQL montado com texto" } }] }), 1);
    expect(s).toContain("api/x.cs:12");
    expect(summarizeTool("ffuf", "lixo", 1)).toContain("lixo");
    expect(summarizeTool("gitleaks", "\n", 0)).toBe("nenhuma senha ou chave no código");
    expect(summarizeTool("osv", "Scanning dir /src\nNo package sources found, --help for usage information.", 128)).toContain("não dá para conferir");
  });
});

describe("reportMarkdown", () => {
  it("lista os itens e os achados", () => {
    const t: SecTest = {
      id: "t",
      projectId: "p",
      conversationId: null,
      mode: "full",
      url: ORIGIN,
      startedAt: new Date().toISOString(),
      status: "done",
      items: freshItems(),
      findings: [{ id: "f", code: "A01", severity: "alta", title: "Arquivo de outra pessoa", explain: "x", confirmed: "duas_vezes", repeat: "curl -i x" }],
      log: [],
      messages: [],
      requests: 3,
      logins: [],
    };
    const md = reportMarkdown(t, "loja");
    expect(md).toContain("# Teste de segurança · loja");
    expect(md).toContain("[Alta] A01 · Arquivo de outra pessoa");
    expect(md).toContain("A10 Erros mal tratados");
  });
});
