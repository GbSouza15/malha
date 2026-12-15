import { describe, expect, it } from "vitest";
import { parseDiagram, wrapText } from "./diagram";

const box = (s: ReturnType<typeof parseDiagram>, text: string) => s!.shapes.find((x) => x.lines.join(" ") === text);

describe("parseDiagram · fluxograma", () => {
  it("lê nós, formas, rótulos e as setas", () => {
    const s = parseDiagram("flowchart LR\n  A[Pedido] -->|ok| B{Aprovado?}\n  B -- sim --> C((Fim))\n  B -.-> D(Volta)\n  C --- D");
    expect(s?.kind).toBe("flowchart");
    expect(s!.shapes.map((x) => [x.lines.join(" "), x.kind])).toEqual([
      ["Pedido", "rect"],
      ["Aprovado?", "diamond"],
      ["Fim", "circle"],
      ["Volta", "round"],
    ]);
    expect(s!.lines).toHaveLength(4);
    expect(s!.lines[2]!.dashed).toBe(true);
    expect(s!.lines[3]!.arrow).toBe(false);
    expect(s!.labels.map((l) => l.text)).toEqual(["ok", "sim"]);
  });

  it("LR põe as camadas lado a lado; TD, uma embaixo da outra", () => {
    const lr = parseDiagram("graph LR\nA-->B-->C")!;
    expect(box(lr, "A")!.x).toBeLessThan(box(lr, "B")!.x);
    expect(box(lr, "B")!.y).toBe(box(lr, "A")!.y);
    const td = parseDiagram("graph TD\nA-->B")!;
    expect(box(td, "A")!.y).toBeLessThan(box(td, "B")!.y);
  });

  it("um laço não trava e a volta sai por fora", () => {
    const s = parseDiagram("flowchart TD\nA-->B\nB-->C\nC-->A")!;
    expect(s.shapes).toHaveLength(3);
    expect(s.lines.some((l) => l.d.includes("C"))).toBe(true);
  });

  it("ignora subgraph, estilos e comentários", () => {
    const s = parseDiagram("flowchart TD\n%% comentário\nsubgraph x\nA-->B\nend\nstyle A fill:#f00\nclassDef k fill:#000");
    expect(s!.shapes).toHaveLength(2);
  });

  it("aspas e entidades viram texto, nunca HTML", () => {
    const s = parseDiagram('flowchart LR\nA["<b>x</b> &amp; y"]');
    expect(s!.shapes[0]!.lines.join(" ")).toBe("<b>x</b> & y");
  });

  it("outro tipo de diagrama ou sintaxe que não dá para ler: null", () => {
    expect(parseDiagram("classDiagram\nA <|-- B")).toBeNull();
    expect(parseDiagram("pie\n\"a\": 1")).toBeNull();
    expect(parseDiagram("flowchart TD\n--> B")).toBeNull();
  });
});

describe("parseDiagram · sequência", () => {
  it("participantes, mensagens, respostas pontilhadas, notas e blocos", () => {
    const s = parseDiagram(
      "sequenceDiagram\n  participant App\n  participant API as Servidor\n  App->>API: POST /login\n  API-->>App: tokens\n  Note over App,API: o access expira\n  loop a cada 15 min\n  App->>App: renova\n  end",
    )!;
    expect(s.kind).toBe("sequence");
    const names = s.shapes.filter((x) => x.kind === "participant").map((x) => x.lines.join(" "));
    expect(names).toEqual(["App", "Servidor"]);
    const msgs = s.lines.filter((l) => !l.guide);
    expect(msgs).toHaveLength(3);
    expect(msgs[1]!.dashed).toBe(true);
    expect(s.labels.map((l) => l.text)).toEqual(expect.arrayContaining(["POST /login", "tokens", "loop · a cada 15 min", "renova"]));
    expect(s.shapes.some((x) => x.lines.join(" ") === "o access expira")).toBe(true);
  });

  it("quem aparece só numa mensagem também vira participante", () => {
    const s = parseDiagram("sequenceDiagram\nA->>B: oi\nB->>C: olá")!;
    expect(s.shapes.filter((x) => x.kind === "participant")).toHaveLength(3);
  });
});

describe("wrapText", () => {
  it("quebra por palavra e respeita <br>", () => {
    expect(wrapText("um dois três quatro cinco seis", 10)).toEqual(["um dois", "três", "quatro", "cinco seis"]);
    expect(wrapText("a<br/>b")).toEqual(["a", "b"]);
  });
});

describe("rótulos de setas irmãs", () => {
  it("não se sobrepõem quando saem do mesmo nó", async () => {
    const { parseDiagram } = await import("./diagram");
    const scene = parseDiagram("flowchart TD\n  A[Usuário envia a senha] --> B[Servidor confere]\n  B -->|Senha correta| C[Abre a sessão]\n  B -->|Senha incorreta| D[Mostra erro]")!;
    const ls = scene.labels.filter((l) => l.bg);
    expect(ls).toHaveLength(2);
    const w = (t: string) => t.length * 7;
    const [a, b] = ls as [(typeof ls)[0], (typeof ls)[0]];
    const apart = Math.abs(a.x - b.x) >= (w(a.text) + w(b.text)) / 2 || Math.abs(a.y - b.y) >= 14;
    expect(apart).toBe(true);
  });
});
