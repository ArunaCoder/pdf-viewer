import { describe, expect, it } from "vitest";

import {
  describePositions,
  layoutSheet,
  type Numbering,
  PAPERS,
  pageListText,
  parsePageRange,
  printResolution,
  selectPages,
  sheetStyles,
} from "./print-plan";

/** Um documento sem números próprios. */
const plain = (total: number, current = 1): Numbering => ({ total, current, labels: null });

describe("intervalo de páginas", () => {
  it("lê páginas soltas e faixas, em ordem e sem repetir", () => {
    expect(parsePageRange("1-3, 7", plain(10))).toEqual([1, 2, 3, 7]);
    expect(parsePageRange("7; 2–3,3", plain(10))).toEqual([2, 3, 7]);
    expect(parsePageRange(" 4 ", plain(10))).toEqual([4]);
    expect(parsePageRange("1, ", plain(10))).toEqual([1]);
  });

  it("completa a ponta vazia com o começo ou o fim do documento", () => {
    expect(parsePageRange("8-", plain(10))).toEqual([8, 9, 10]);
    expect(parsePageRange("-2", plain(10))).toEqual([1, 2]);
  });

  it("recusa o que não entende e a página que não existe", () => {
    for (const text of ["", " , ", "-", "a", "1 3", "1-2-3", "0", "3-1", "11", "9-11", "1.5"]) {
      expect(parsePageRange(text, plain(10)), text).toBeNull();
    }
    expect(parsePageRange("1-99999999999999999999", plain(10))).toBeNull();
  });

  it("os números são os do documento, e a posição vale para o que não é número dele", () => {
    const book: Numbering = {
      total: 7,
      current: 1,
      labels: ["i", "ii", "iii", "1", "2", "3", "A-1"],
    };
    expect(parsePageRange("2", book)).toEqual([5]);
    expect(parsePageRange("1-3", book)).toEqual([4, 5, 6]);
    expect(parsePageRange("ii-1, 3", book)).toEqual([2, 3, 4, 6]);
    expect(parsePageRange("II", book)).toEqual([2]);
    expect(parsePageRange("7", book)).toEqual([7]);
    expect(parsePageRange("A-1", book)).toEqual([7]);
    expect(parsePageRange("3-A-1", book)).toEqual([6, 7]);
    expect(parsePageRange("-i", book)).toEqual([1]);
    expect(parsePageRange("3-", book)).toEqual([6, 7]);
    expect(parsePageRange("3-1", book)).toBeNull();
    expect(parsePageRange("iv", book)).toBeNull();
  });

  it("na numeração que recomeça, vale a parte que se lê", () => {
    const labels = ["1", "2", "3", "4", "1", "2", "3", "4"];
    expect(parsePageRange("2-3", { total: 8, current: 1, labels })).toEqual([2, 3]);
    expect(parsePageRange("2-3", { total: 8, current: 7, labels })).toEqual([6, 7]);
    expect(parsePageRange("4-1", { total: 8, current: 1, labels })).toEqual([4, 5]);
  });
});

describe("escolha das páginas", () => {
  it("todas, só ímpares e só pares", () => {
    expect(selectPages({ scope: "all", range: "", parity: "both" }, plain(3, 1))).toEqual([
      1, 2, 3,
    ]);
    expect(selectPages({ scope: "all", range: "", parity: "odd" }, plain(5, 1))).toEqual([1, 3, 5]);
    expect(selectPages({ scope: "all", range: "", parity: "even" }, plain(5, 1))).toEqual([2, 4]);
  });

  it("a paridade vale dentro do intervalo, e não vale para a página atual", () => {
    expect(selectPages({ scope: "range", range: "2-5", parity: "even" }, plain(9, 1))).toEqual([
      2, 4,
    ]);
    expect(selectPages({ scope: "range", range: "3", parity: "even" }, plain(9, 1))).toEqual([]);
    expect(selectPages({ scope: "current", range: "", parity: "even" }, plain(9, 7))).toEqual([7]);
    expect(selectPages({ scope: "range", range: "x", parity: "odd" }, plain(9, 1))).toBeNull();
  });
});

describe("posição das páginas em palavras", () => {
  it("junta as seguidas e resume quando são muitas partes", () => {
    expect(describePositions([])).toBe("");
    expect(describePositions([5])).toBe("a 5ª");
    expect(describePositions([4, 5, 6])).toBe("da 4ª à 6ª");
    expect(describePositions([1, 2, 5, 7, 8])).toBe("da 1ª à 2ª, a 5ª e da 7ª à 8ª");
    expect(describePositions([1, 3, 5, 7, 9, 11])).toBe("entre a 1ª e a 11ª");
  });

  it("escreve a lista como se digita um intervalo, com os números do documento", () => {
    expect(pageListText([1, 2, 3, 7], null)).toBe("1-3, 7");
    expect(pageListText([2, 3, 5], ["i", "ii", "1", "2", "3"])).toBe("ii-1, 3");
    expect(pageListText([], null)).toBe("");
  });
});

describe("folha", () => {
  it("no tamanho real, a folha é do tamanho da página", () => {
    const page = { width: 500, height: 300 };
    expect(layoutSheet(page, null)).toEqual({
      sheet: page,
      image: { width: 500, height: 300, left: 0, top: 0 },
      scale: 1,
    });
  });

  it("ajustada, a folha acompanha a orientação e a página fica inteira e centrada", () => {
    const { sheet, image, scale } = layoutSheet({ width: 1000, height: 500 }, PAPERS.a4);
    expect(sheet.width).toBeCloseTo(841.89, 1);
    expect(sheet.height).toBeCloseTo(595.28, 1);
    expect(scale).toBeCloseTo(0.8419, 3);
    expect(image.left).toBeCloseTo(0);
    expect(image.top).toBeCloseTo((595.28 - 420.94) / 2, 1);
  });
});

describe("resolução", () => {
  const a4 = PAPERS.a4;

  it("cai com o número de páginas e nunca passa do que o autor autoriza", () => {
    expect(printResolution(a4, 1, false)).toBe(300);
    expect(printResolution(a4, 40, false)).toBe(200);
    expect(printResolution(a4, 500, false)).toBe(150);
    expect(printResolution(a4, 1, true)).toBe(150);
  });

  it("a folha enorme fica dentro do que um canvas comporta", () => {
    const plan = { width: 4 * a4.width, height: 4 * a4.height };
    const dpi = printResolution(plan, 1, false);
    expect(((plan.width * dpi) / 72) * ((plan.height * dpi) / 72)).toBeLessThanOrEqual(36_000_001);
    expect(dpi).toBeGreaterThan(149);
    const receipt = { width: 200, height: 14_400 };
    expect((receipt.height * printResolution(receipt, 1, false)) / 72).toBeLessThanOrEqual(16_384);
  });
});

describe("páginas nomeadas", () => {
  it("cada tamanho de folha tem a sua regra, e folhas iguais a dividem", () => {
    const { css, names } = sheetStyles([
      { width: 595, height: 842 },
      { width: 1190.5512, height: 841.8898 },
      { width: 595, height: 842 },
    ]);
    expect(names).toEqual(["sheet-1", "sheet-2", "sheet-1"]);
    expect(css).toBe(
      "@page sheet-1 { size: 595pt 842pt; margin: 0; }\n@page sheet-2 { size: 1190.55pt 841.89pt; margin: 0; }",
    );
  });
});
