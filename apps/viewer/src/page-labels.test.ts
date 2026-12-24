import { describe, expect, it } from "vitest";

import { labelOf, pageFromText, usefulLabels } from "./page-labels";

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
});

describe("pageFromText", () => {
  it("prefere o rótulo do documento ao número da posição", () => {
    expect(pageFromText("iii", LABELS, 6)).toBe(3);
    expect(pageFromText("2", LABELS, 6)).toBe(5);
    expect(pageFromText(" III ", LABELS, 6)).toBe(3);
    expect(pageFromText("a-1", LABELS, 6)).toBe(6);
  });

  it("aceita a posição quando nenhum rótulo é igual", () => {
    expect(pageFromText("6", LABELS, 6)).toBe(6);
    expect(pageFromText("3", null, 6)).toBe(3);
  });

  it("recusa o que não indica página do documento", () => {
    for (const text of ["", "  ", "abc", "0", "7", "-1", "2.5", "12abc"]) {
      expect(pageFromText(text, LABELS, 6), text).toBeNull();
    }
  });
});
