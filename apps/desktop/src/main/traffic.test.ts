import { describe, expect, it } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { checkSend, maskRequest, scrub, sendRaw, unmask } from "./traffic";
import { applyIdea, fillMarks, fuzzFlags, fuzzMarks, MASK, parseIdeas, parseRequestText, requestText, type TrafficRequest } from "../shared/traffic";

const req: TrafficRequest = {
  method: "POST",
  url: "http://localhost:3000/api/pedidos/1042?token=abc123xyz",
  headers: [
    ["Content-Type", "application/json"],
    ["Authorization", "Bearer segredo-jwt-1"],
    ["Cookie", "sessao=s3ss10n; tema=escuro"],
  ],
  body: '{"cep":"01310-100","senha":"minha-senha","qtd":2}',
};

describe("Tráfego: segredos", () => {
  it("a tela vê •••• no lugar de tokens, cookies e senhas; ao mandar, os valores voltam", () => {
    const { masked, secrets } = maskRequest(req);
    const text = requestText(masked);
    for (const secret of ["segredo-jwt-1", "s3ss10n", "escuro", "minha-senha", "abc123xyz"]) expect(text).not.toContain(secret);
    expect(text).toContain(`Authorization: Bearer ${MASK}`);
    expect(text).toContain(`Cookie: sessao=${MASK}; tema=${MASK}`);
    expect(text).toContain(`"senha":"${MASK}"`);
    expect(text).toContain('"cep":"01310-100"');
    // A pessoa troca o pedido 1042 pelo 1043 e manda: os segredos voltam, a mudança fica.
    const edited = parseRequestText(text.replace("/1042", "/1043"));
    const real = unmask(edited, secrets);
    expect(real.url).toBe("http://localhost:3000/api/pedidos/1043?token=abc123xyz");
    expect(real.headers).toContainEqual(["Authorization", "Bearer segredo-jwt-1"]);
    expect(real.body).toBe(req.body);
    expect(scrub("eco: minha-senha e s3ss10n", secrets)).toBe(`eco: ${MASK} e ${MASK}`);
  });

  it("só manda para este computador, fora do Nunca atacar e sem quebra de linha em cabeçalho", () => {
    expect(() => checkSend({ ...req, url: "https://exemplo.com/x" }, [])).toThrow(/localhost/);
    expect(() => checkSend(req, ["/api/pedidos/**"])).toThrow(/Nunca atacar/);
    expect(() => checkSend({ ...req, headers: [["X", "a\r\nHost: outro"]] }, [])).toThrow(/quebra de linha/);
    expect(() => checkSend({ ...req, method: "GET /" }, [])).toThrow(/método/);
    expect(() => checkSend(req, ["/logout"])).not.toThrow();
  });

  it("manda de verdade e devolve a resposta", async () => {
    const app = createServer((q, res) => {
      let body = "";
      q.on("data", (c) => (body += c));
      q.on("end", () => res.writeHead(201, { "x-eco": q.headers.authorization ?? "" }).end(`${q.method} ${q.url} ${body}`));
    });
    await new Promise<void>((done) => app.listen(0, "127.0.0.1", done));
    const port = (app.address() as AddressInfo).port;
    try {
      const res = await sendRaw({ method: "PUT", url: `http://127.0.0.1:${port}/x`, headers: [["Authorization", "Bearer t"], ["Host", "ignorado"]], body: "oi" });
      expect(res.status).toBe(201);
      expect(res.body).toBe("PUT /x oi");
      expect(res.headers).toContainEqual(["x-eco", "Bearer t"]);
    } finally {
      app.close();
    }
  });
});

describe("Tráfego: Fuzz e ideias", () => {
  it("marca com §, troca pelo valor e aponta o que fugiu do normal", () => {
    const r = parseRequestText("GET http://localhost:3000/frete?cep=§01310§\nAccept: */*\n\n");
    expect(fuzzMarks(r)).toBe(1);
    expect(fillMarks(r).url).toBe("http://localhost:3000/frete?cep=01310");
    expect(fillMarks(r, "' OR 1=1--").url).toBe("http://localhost:3000/frete?cep=' OR 1=1--");
    const base = { status: 200, ms: 40, body: '{"frete": 10}' };
    expect(fuzzFlags("'", { status: 500, ms: 50, body: "ERROR: unterminated quoted string at or near" }, base)).toEqual(["erro 500", "erro de banco na resposta"]);
    expect(fuzzFlags("<script>alert(1)</script>", { status: 200, ms: 30, body: "CEP <script>alert(1)</script> inválido" }, base)).toEqual(["devolveu o texto sem escapar"]);
    expect(fuzzFlags("1", { status: 200, ms: 30, body: "{}" }, base)).toEqual([]);
    expect(fuzzMarks({ ...r, url: "http://x/§a" })).toBe(-1);
  });

  it("lê as ideias da IA só do bloco malha-testes e aplica a mudança", () => {
    const answer = 'Aqui vão:\n```malha-testes\n[{"title":"Pedido de outra pessoa","why":"ver se troca de id passa","path":"/api/pedidos/1043","expect":"blocked"},{"title":"Sem login","removeHeaders":["Authorization"],"expect":"blocked"},{"why":"sem título"},{"title":"x","method":"get /","setHeaders":{"Bad Name":"v","X-Ok":"1"}}]\n```';
    const ideas = parseIdeas(answer)!;
    expect(ideas.map((i) => i.title)).toEqual(["Pedido de outra pessoa", "Sem login", "x"]);
    expect(ideas[2]).toEqual({ title: "x", why: "", expect: "blocked", setHeaders: { "X-Ok": "1" } });
    const masked = maskRequest(req).masked;
    expect(applyIdea(masked, ideas[0]!).url).toBe("http://localhost:3000/api/pedidos/1043");
    expect(applyIdea(masked, ideas[1]!).headers.some(([k]) => k === "Authorization")).toBe(false);
    expect(parseIdeas("sem bloco")).toBeNull();
  });
});
