import { describe, expect, it } from "vitest";
import { describeOther, readTools, writeTools } from "./tools";

describe("readTools / writeTools", () => {
  it("separa as ferramentas da tela do resto, que é mantido", () => {
    const sel = readTools(["Grep", "Read", "Bash(node *)", "mcp__x__y"]);
    expect([...sel.tools]).toEqual(["Grep", "Read"]);
    expect(sel.others).toEqual(["Bash(node *)", "mcp__x__y"]);
  });

  it("ida e volta preserva tudo, na ordem da tela", () => {
    const sel = readTools(["Grep", "Read", "Bash(node *)"]);
    sel.tools.add("Edit");
    expect(writeTools(sel)).toEqual(["Read", "Grep", "Edit", "Bash(node *)"]);
  });

  it("descreve regras de comando em português", () => {
    expect(describeOther("Bash(node *)")).toBe("o comando node *");
    expect(describeOther("mcp__x__y")).toBe("mcp__x__y");
  });
});
