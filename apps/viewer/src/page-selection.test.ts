import { describe, expect, it } from "vitest";

import { PageSelection } from "./page-selection";

describe("seleção de páginas", () => {
  it("o Ctrl põe e tira uma página, e elas saem em ordem", () => {
    const selection = new PageSelection();
    for (const page of [7, 2, 10, 2]) selection.toggle(page);
    expect(selection.pages).toEqual([7, 10]);
    expect(selection.has(2)).toBe(false);
  });

  it("o Shift vai da última escolhida até a de agora, para os dois lados", () => {
    const selection = new PageSelection();
    selection.clear(4);
    selection.extendTo(6);
    expect(selection.pages).toEqual([4, 5, 6]);
    selection.extendTo(2);
    expect(selection.pages, "o ponto de partida não muda").toEqual([2, 3, 4]);
    selection.toggle(9);
    selection.extendTo(10);
    expect(selection.pages).toEqual([9, 10]);
  });

  it("seleciona todas e solta tudo", () => {
    const selection = new PageSelection();
    selection.all(3);
    expect(selection.size).toBe(3);
    selection.clear();
    expect(selection.pages).toEqual([]);
  });
});
