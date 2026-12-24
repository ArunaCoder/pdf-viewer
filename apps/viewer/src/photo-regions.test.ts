import { describe, expect, it } from "vitest";

import { type Box, common, imageRegions, isPhoto, joined } from "./photo-regions";

const box = (left: number, top: number, right: number, bottom: number): Box => ({
  left,
  top,
  right,
  bottom,
});

/** Três cantos de uma imagem em pé, na ordem em que o pdf.js os anota. */
const upright = ({ left, top, right, bottom }: Box): number[] => [
  left,
  bottom,
  left,
  top,
  right,
  bottom,
];

function expectBox(found: Box | undefined, wanted: Box): void {
  for (const side of ["left", "top", "right", "bottom"] as const) {
    expect(found?.[side], side).toBeCloseTo(wanted[side], 5);
  }
}

describe("onde estão as imagens da página", () => {
  it("acha a imagem em pé, qualquer que seja o canto por onde ela começa", () => {
    const place = box(0.1, 0.2, 0.5, 0.6);
    const corners = [
      upright(place),
      [0.5, 0.2, 0.5, 0.6, 0.1, 0.2],
      [0.1, 0.2, 0.5, 0.2, 0.1, 0.6],
    ];
    for (const three of corners) {
      const [region, ...others] = imageRegions(three);
      expect(others).toEqual([]);
      expectBox(region?.box, place);
      expect(region?.corners, "em pé, a caixa já diz tudo").toBeNull();
    }
  });

  it("guarda os quatro cantos da inclinada, na ordem em que se contorna", () => {
    const [region] = imageRegions([0.5, 0.2, 0.8, 0.5, 0.2, 0.5]);
    expectBox(region?.box, box(0.2, 0.2, 0.8, 0.8));
    expect(
      region?.corners?.map((corner) => corner.map((value) => Number(value.toFixed(3)))),
    ).toEqual([
      [0.5, 0.2],
      [0.8, 0.5],
      [0.5, 0.8],
      [0.2, 0.5],
    ]);
  });

  it("junta as faixas e os ladrilhos em que a imagem foi cortada", () => {
    const strips = [0, 1, 2, 3].map((row) => box(0.1, 0.1 + row * 0.2, 0.9, 0.3 + row * 0.2));
    expect(joined(strips)).toHaveLength(1);
    expectBox(joined(strips)[0], box(0.1, 0.1, 0.9, 0.9));

    const tiles = strips.flatMap(({ top, bottom }) => [
      box(0.5, top, 0.9, bottom),
      box(0.1, top, 0.5, bottom),
    ]);
    expect(joined(tiles)).toHaveLength(1);
    expectBox(joined(tiles)[0], box(0.1, 0.1, 0.9, 0.9));
  });

  it("não junta imagens vizinhas que têm papel entre elas", () => {
    expect(joined([box(0.1, 0.1, 0.5, 0.3), box(0.1, 0.32, 0.5, 0.5)])).toHaveLength(2);
    expect(joined([box(0.1, 0.1, 0.5, 0.3), box(0.1, 0.3, 0.6, 0.5)])).toHaveLength(2);
  });

  it("corta o que passa da página, e deixa de fora o ícone e o mosaico", () => {
    expectBox(imageRegions(upright(box(-0.2, 0.1, 0.4, 1.3)))[0]?.box, box(0, 0.1, 0.4, 1));
    expect(imageRegions(upright(box(0.1, 0.1, 0.12, 0.12)))).toEqual([]);
    expect(imageRegions(upright(box(1.2, 0.1, 1.6, 0.5)))).toEqual([]);
    const mosaic = Array.from({ length: 2001 }, () => upright(box(0.1, 0.1, 0.9, 0.9))).flat();
    expect(imageRegions(mosaic)).toEqual([]);
  });

  it("examina as maiores quando são muitas", () => {
    const many = Array.from({ length: 60 }, (_, index) =>
      upright(box(0, 0, 0.1 + index / 100, 0.1 + index / 200)),
    ).flat();
    const regions = imageRegions(many);
    expect(regions).toHaveLength(40);
    expectBox(regions[0]?.box, box(0, 0, 0.69, 0.395));
  });

  it("o que duas caixas têm em comum não fica com largura negativa", () => {
    expect(common(box(0, 0, 0.5, 0.5), box(0.2, 0.3, 1, 1))).toEqual(box(0.2, 0.3, 0.5, 0.5));
    expect(common(box(0, 0, 0.2, 0.2), box(0.5, 0.5, 1, 1))).toEqual(box(0.5, 0.5, 0.5, 0.5));
  });
});

describe("o que é fotografia", () => {
  /** Uma imagem de 48 pontos de lado, em cinza: `at` diz a luz de cada um, de 0 a 255. */
  const gray = (at: (x: number, y: number) => number): number[] =>
    Array.from({ length: 48 * 48 }, (_, index) => {
      const light = at(index % 48, Math.floor(index / 48));
      return [light, light, light, 255];
    }).flat();

  it("a de meios-tons e a escura são; a tinta em papel branco, amarelado ou à sombra, não", () => {
    const cases: Array<[string, boolean, (x: number, y: number) => number]> = [
      ["paisagem", true, (x, y) => (y < 20 ? 210 : 60 + x)],
      ["cena escura", true, (x) => 20 + x],
      ["retrato em fundo branco", true, (x, y) => (Math.hypot(x - 24, y - 26) < 20 ? 90 : 250)],
      ["texto digitalizado", false, (x, y) => (y % 4 === 0 && x > 5 ? 30 : 250)],
      ["papel amarelado", false, (_, y) => (y % 5 === 0 ? 40 : 190)],
      ["papel à sombra", false, (x, y) => (y % 5 === 0 ? 30 : 200 - x)],
      ["assinatura", false, (x, y) => (Math.abs(x - y) < 2 ? 0 : 255)],
      ["papel em branco", false, () => 255],
    ];
    for (const [name, photo, at] of cases) expect(isPhoto(gray(at)), name).toBe(photo);
  });

  it("os pontos fora da imagem inclinada não contam", () => {
    const tilted = gray(() => 240).map((value, index) => {
      const outside = Math.floor(index / 4) % 48 < 24;
      return outside ? 0 : value;
    });
    expect(isPhoto(tilted), "só o papel dela foi visto").toBe(false);
    expect(isPhoto(gray(() => 0).map(() => 0)), "nada foi visto").toBe(false);
  });
});
