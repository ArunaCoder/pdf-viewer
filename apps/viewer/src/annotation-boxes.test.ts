import { describe, expect, it } from "vitest";

import {
  type Box,
  bounds,
  imageSize,
  lineBoxes,
  quadPoints,
  quadsContain,
} from "./annotation-boxes";

const box = (left: number, top: number, right: number, bottom: number): Box => ({
  left,
  top,
  right,
  bottom,
});

describe("caixas do realce", () => {
  it("junta os trechos de uma linha, mesmo com letra de outro tamanho no meio", () => {
    expect(lineBoxes([box(0, 10, 40, 20), box(42, 8, 60, 20), box(60, 10, 90, 20)])).toEqual([
      box(0, 8, 90, 20),
    ]);
  });

  it("mantém linhas e colunas separadas", () => {
    const lines = [box(0, 10, 90, 20), box(0, 24, 50, 34), box(200, 24, 260, 34)];
    expect(lineBoxes(lines)).toEqual(lines);
  });

  it("ignora trecho sem largura ou sem altura", () => {
    expect(lineBoxes([box(5, 10, 5, 20), box(0, 10, 40, 10)])).toEqual([]);
  });

  it("lê as medidas do retângulo do navegador, que não são propriedades próprias dele", () => {
    class Rectangle {
      get left() {
        return 0;
      }
      get top() {
        return 10;
      }
      get right() {
        return 40;
      }
      get bottom() {
        return 20;
      }
    }
    expect(lineBoxes([new Rectangle()])).toEqual([box(0, 10, 40, 20)]);
  });

  it("não altera as caixas recebidas", () => {
    const boxes = [box(0, 10, 40, 20), box(42, 10, 60, 20)];
    lineBoxes(boxes);
    expect(boxes[0]).toEqual(box(0, 10, 40, 20));
  });
});

describe("caixas no espaço da página", () => {
  it("escreve os cantos de cima antes dos de baixo, venham como vierem", () => {
    expect(quadPoints([[90, 700, 10, 720]])).toEqual([10, 720, 90, 720, 10, 700, 90, 700]);
  });

  it("acha o retângulo que contém todas", () => {
    expect(
      bounds([
        [10, 700, 90, 720],
        [5, 680, 40, 695],
      ]),
    ).toEqual([5, 680, 90, 720]);
  });

  it("diz se um ponto está numa das linhas, e não no vão entre elas", () => {
    const quads = quadPoints([
      [10, 700, 90, 720],
      [10, 640, 40, 660],
    ]);
    expect(quadsContain(quads, [50, 710])).toBe(true);
    expect(quadsContain(quads, [20, 650])).toBe(true);
    expect(quadsContain(quads, [50, 680])).toBe(false);
    expect(quadsContain(quads, [80, 650])).toBe(false);
  });
});

describe("tamanho da imagem na página", () => {
  const page = { width: 600, height: 800 };

  it("a imagem pequena entra no tamanho dela", () => {
    expect(imageSize({ width: 200, height: 100 }, page)).toEqual({ width: 150, height: 75 });
  });

  it("a grande cabe em metade da página, sem deformar", () => {
    expect(imageSize({ width: 4000, height: 1000 }, page)).toEqual({ width: 300, height: 75 });
    expect(imageSize({ width: 1000, height: 4000 }, page)).toEqual({ width: 100, height: 400 });
  });
});
