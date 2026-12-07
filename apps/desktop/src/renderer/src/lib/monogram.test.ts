import { describe, expect, it } from "vitest";
import { HUES, initials, makeIcon, nextHue, readIcon } from "./monogram";

describe("initials", () => {
  it("uma palavra dá as duas primeiras letras", () => {
    expect(initials("Revisor")).toBe("Re");
    expect(initials("desenvolvedor")).toBe("De");
  });
  it("várias palavras dão a primeira de cada uma das duas primeiras, sem preposições", () => {
    expect(initials("Organizador de ideias")).toBe("OI");
    expect(initials("Revisor de código")).toBe("RC");
  });
  it("o que vem depois de ' - ' é complemento", () => {
    expect(initials("Revisor - UnyraERP")).toBe("Re");
    expect(initials("Organizador de Ideias - UnyraERP")).toBe("OI");
  });
  it("aguenta nomes curtos, vazios e com acento", () => {
    expect(initials("X")).toBe("X");
    expect(initials("")).toBe("?");
    expect(initials("Ética")).toBe("Ét");
    expect(initials("loja-online")).toBe("LO");
  });
});

describe("icon", () => {
  it("lê cor e letras", () => {
    expect(readIcon("violeta")).toEqual({ hue: "violeta", letters: null });
    expect(readIcon("violeta:Re")).toEqual({ hue: "violeta", letters: "Re" });
  });
  it("ícone antigo vira sempre a mesma cor da paleta", () => {
    const a = readIcon("saturno");
    expect(HUES.some((h) => h.id === a.hue)).toBe(true);
    expect(a.letters).toBeNull();
    expect(readIcon("saturno")).toEqual(a);
  });
  it("monta e limita as letras a duas", () => {
    expect(makeIcon("azul", "Abc")).toBe("azul:Ab");
    expect(makeIcon("azul", "  ")).toBe("azul");
    expect(makeIcon("azul", "a:b")).toBe("azul:ab");
    expect(readIcon(makeIcon("rosa", "Mi"))).toEqual({ hue: "rosa", letters: "Mi" });
  });
  it("a próxima cor é a primeira livre", () => {
    expect(nextHue([])).toBe("ambar");
    expect(nextHue(["ambar", "violeta:Re"])).toBe("verde");
  });
});
