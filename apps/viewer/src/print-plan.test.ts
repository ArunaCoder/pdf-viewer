import { describe, expect, it } from "vitest";

import {
  layoutSheet,
  PAPERS,
  parsePageRange,
  printResolution,
  selectPages,
  sheetStyles,
} from "./print-plan";

describe("intervalo de páginas", () => {
  it("lê páginas soltas e faixas, em ordem e sem repetir", () => {
    expect(parsePageRange("1-3, 7", 10)).toEqual([1, 2, 3, 7]);
    expect(parsePageRange("7; 2–3,3", 10)).toEqual([2, 3, 7]);
    expect(parsePageRange(" 4 ", 10)).toEqual([4]);
    expect(parsePageRange("1, ", 10)).toEqual([1]);
  });

  it("completa a ponta vazia com o começo ou o fim do documento", () => {
    expect(parsePageRange("8-", 10)).toEqual([8, 9, 10]);
    expect(parsePageRange("-2", 10)).toEqual([1, 2]);
  });

  it("recusa o que não entende e a página que não existe", () => {
    for (const text of ["", " , ", "-", "a", "1 3", "1-2-3", "0", "3-1", "11", "9-11", "1.5"]) {
      expect(parsePageRange(text, 10), text).toBeNull();
    }
    expect(parsePageRange("1-99999999999999999999", 10)).toBeNull();
  });
});

describe("escolha das páginas", () => {
  it("todas, só ímpares e só pares", () => {
    expect(selectPages({ scope: "all", range: "", parity: "both" }, 1, 3)).toEqual([1, 2, 3]);
    expect(selectPages({ scope: "all", range: "", parity: "odd" }, 1, 5)).toEqual([1, 3, 5]);
    expect(selectPages({ scope: "all", range: "", parity: "even" }, 1, 5)).toEqual([2, 4]);
  });

  it("a paridade vale dentro do intervalo, e não vale para a página atual", () => {
    expect(selectPages({ scope: "range", range: "2-5", parity: "even" }, 1, 9)).toEqual([2, 4]);
    expect(selectPages({ scope: "range", range: "3", parity: "even" }, 1, 9)).toEqual([]);
    expect(selectPages({ scope: "current", range: "", parity: "even" }, 7, 9)).toEqual([7]);
    expect(selectPages({ scope: "range", range: "x", parity: "odd" }, 1, 9)).toBeNull();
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
