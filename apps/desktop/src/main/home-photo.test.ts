import { describe, expect, it } from "vitest";
import { parseBing } from "./home-photo";

describe("foto do dia", () => {
  it("monta o endereço da foto em 1920x1080 e separa título e crédito; ignora o que não é do Bing", () => {
    const list = parseBing({
      images: [
        { urlbase: "/th?id=OHR.Lagoa_PT-BR123", title: "Lagoa ao amanhecer", copyright: "Lagoa, Portugal (© Fulano/Getty Images)", startdate: "20261110" },
        { url: "/th?id=OHR.Duna_PT-BR9_1920x1080.jpg", copyright: "Dunas do Saara (© Ciclano)" },
        { url: "https://outro-site.com/x.jpg" },
      ],
    });
    expect(list).toEqual([
      { url: "https://www.bing.com/th?id=OHR.Lagoa_PT-BR123_1920x1080.jpg", title: "Lagoa ao amanhecer", credit: "Lagoa, Portugal (© Fulano/Getty Images)", date: "20261110" },
      { url: "https://www.bing.com/th?id=OHR.Duna_PT-BR9_1920x1080.jpg", title: "Dunas do Saara", credit: "Dunas do Saara (© Ciclano)", date: "" },
    ]);
    expect(parseBing({})).toEqual([]);
  });
});
