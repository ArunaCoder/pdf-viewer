import { describe, expect, it } from "vitest";

import { contentHeight, rowWindow, scrollToRow } from "./virtual-rows";

const ROW = 50;
const HEIGHT = 400;

describe("linhas à vista", () => {
  it("são só as que cabem, as cortadas nas pontas também", () => {
    const rows = rowWindow(1000, ROW, { scrollTop: 125, height: HEIGHT });
    expect([rows.first, rows.end]).toEqual([2, 11]);
    expect(rows.topOf(2)).toBe(100);
    expect(contentHeight(1000, ROW)).toBe(50_000);
  });

  it("uma lista curta cabe inteira, e uma vazia não tem nenhuma", () => {
    const short = rowWindow(3, ROW, { scrollTop: 0, height: HEIGHT });
    expect([short.first, short.end]).toEqual([0, 3]);
    const empty = rowWindow(0, ROW, { scrollTop: 0, height: HEIGHT });
    expect([empty.first, empty.end]).toEqual([0, 0]);
  });

  it("a rolagem de uma lista que encolheu não passa do fim", () => {
    const rows = rowWindow(3, ROW, { scrollTop: 9000, height: HEIGHT });
    expect([rows.first, rows.end]).toEqual([3, 3]);
  });
});

describe("ir a uma linha", () => {
  const to = (index: number, scrollTop: number) =>
    scrollToRow(index, 1000, ROW, { scrollTop, height: HEIGHT });

  it("a que já está à vista não move a lista", () => {
    expect(to(5, 125)).toBe(125);
  });

  it("a vizinha encosta na borda, e a distante vem para o meio", () => {
    expect(to(2, 125)).toBe(100);
    expect(to(10, 125)).toBe(150);
    expect(to(500, 0)).toBe(500 * ROW - (HEIGHT - ROW) / 2);
  });

  it("as das pontas não pedem rolagem que não existe", () => {
    expect(to(0, 20_000)).toBe(0);
    expect(to(999, 0)).toBe(1000 * ROW - HEIGHT);
  });
});

describe("lista mais alta do que o navegador rola", () => {
  const COUNT = 3_000_000;
  const windowAt = (scrollTop: number) => rowWindow(COUNT, ROW, { scrollTop, height: HEIGHT });

  it("alcança a primeira e a última linha", () => {
    const content = contentHeight(COUNT, ROW);
    expect(content).toBeLessThan(33_000_000);
    const end = content - HEIGHT;
    expect(windowAt(0).first).toBe(0);
    expect(windowAt(end).end).toBe(COUNT);
    expect(windowAt(end).topOf(COUNT - 1)).toBeCloseTo(content - ROW, 0);
  });

  it("ir a uma linha a deixa inteira à vista", () => {
    for (const index of [0, 1, 1234, 1_500_000, COUNT - 1]) {
      const scrollTop = scrollToRow(index, COUNT, ROW, { scrollTop: 5_000_000, height: HEIGHT });
      const top = windowAt(scrollTop).topOf(index) - scrollTop;
      expect(top, `linha ${index}`).toBeGreaterThanOrEqual(-0.01);
      expect(top + ROW, `linha ${index}`).toBeLessThanOrEqual(HEIGHT + 0.01);
    }
  });
});
