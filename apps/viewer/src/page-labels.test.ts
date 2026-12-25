import { describe, expect, it } from "vitest";

import {
  labelOf,
  pageFromText,
  pageName,
  pagesFromText,
  spokenPage,
  usefulLabels,
} from "./page-labels";

const LABELS = ["i", "ii", "iii", "1", "2", "A-1"];

describe("rótulos de página", () => {
  it("ignora os que só repetem a posição", () => {
    expect(usefulLabels(["1", "2", "3"])).toBeNull();
    expect(usefulLabels(["", "", ""])).toBeNull();
    expect(usefulLabels(null)).toBeNull();
    expect(usefulLabels(LABELS)).toBe(LABELS);
  });

  it("dá o rótulo da página, ou nada quando ela não tem", () => {
    expect(labelOf(LABELS, 3)).toBe("iii");
    expect(labelOf(["capa", ""], 2)).toBeNull();
    expect(labelOf(null, 1)).toBeNull();
  });

  it("nomeia a página com o rótulo e, quando ele difere, a posição", () => {
    expect(pageName(LABELS, 5, 6)).toBe("2 (5 de 6)");
    expect(pageName(["capa", "2"], 2, 2)).toBe("2");
    expect(pageName(null, 4, 6)).toBe("4");
  });

  it("diz a quem não vê a página em que se está e quantas há", () => {
    expect(spokenPage(null, 4, 6)).toBe("Página 4 de 6");
    expect(spokenPage(LABELS, 5, 6)).toBe("Página 2 (5 de 6)");
  });
});

describe("pageFromText", () => {
  it("prefere o rótulo do documento ao número da posição", () => {
    expect(pageFromText("iii", LABELS, 6, 1)).toBe(3);
    expect(pageFromText("2", LABELS, 6, 1)).toBe(5);
    expect(pageFromText(" III ", LABELS, 6, 1)).toBe(3);
    expect(pageFromText("a-1", LABELS, 6, 1)).toBe(6);
  });

  it("aceita a posição quando nenhum rótulo é igual", () => {
    expect(pageFromText("6", LABELS, 6, 1)).toBe(6);
    expect(pageFromText("3", null, 6, 1)).toBe(3);
  });

  it("recusa o que não indica página do documento", () => {
    for (const text of ["", "  ", "abc", "0", "7", "-1", "2.5", "12abc"]) {
      expect(pageFromText(text, LABELS, 6, 1), text).toBeNull();
    }
  });

  it("na numeração que recomeça, indica a página mais próxima da que se lê", () => {
    const restarted = ["1", "2", "3", "4", "1", "2", "3", "4"];
    expect(pagesFromText("3", restarted, 8)).toEqual([3, 7]);
    expect(pageFromText("3", restarted, 8, 7)).toBe(7);
    expect(pageFromText("3", restarted, 8, 2)).toBe(3);
    expect(pageFromText("8", restarted, 8, 1)).toBe(8);
  });
});
