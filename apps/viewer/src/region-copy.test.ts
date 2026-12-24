import { describe, expect, it } from "vitest";

import { intersection, regionRatio } from "./region-copy";

describe("nitidez da região copiada", () => {
  it("chega a 200 pontos por polegada, por menor que a página esteja na tela", () => {
    expect(regionRatio({ width: 300, height: 200 }, 50, 1)).toBe(4);
  });

  it("não perde para a tela, que pode ser mais nítida que isso", () => {
    expect(regionRatio({ width: 300, height: 200 }, 400, 2)).toBe(2);
  });

  it("para onde a imagem não caberia na memória", () => {
    const size = { width: 7000, height: 5000 };
    expect(regionRatio(size, 20, 1)).toBe(1);
  });
});

describe("a parte da região em cada página", () => {
  const sheet = new DOMRect(100, 50, 400, 600);

  it("é o que as duas têm em comum", () => {
    expect(intersection(sheet, new DOMRect(0, 0, 200, 100))).toMatchObject({
      left: 100,
      top: 50,
      width: 100,
      height: 50,
    });
  });

  it("não existe quando elas só se encostam, ou nem isso", () => {
    expect(intersection(sheet, new DOMRect(500, 50, 10, 10))).toBeNull();
    expect(intersection(sheet, new DOMRect(0, 0, 10, 10))).toBeNull();
  });
});
