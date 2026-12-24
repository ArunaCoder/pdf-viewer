import { describe, expect, it } from "vitest";

import { PageTurner, type WheelLike, wheelScroll, zoomFactor } from "./wheel";

const wheel = (event: Partial<WheelLike>): WheelLike => ({
  deltaX: 0,
  deltaY: 0,
  deltaMode: 0,
  shiftKey: false,
  ...event,
});

describe("zoomFactor", () => {
  it("acompanha a abertura dos dedos na pinça", () => {
    const step = zoomFactor(wheel({ deltaY: -2 }), false);
    expect(step ** 15).toBeCloseTo(1.35, 2);
  });

  it("amplia 10% por dente da roda e volta ao mesmo zoom", () => {
    expect(zoomFactor(wheel({ deltaY: -100 }), true)).toBeCloseTo(1.1);
    const back = zoomFactor(wheel({ deltaY: 100 }), true);
    expect(zoomFactor(wheel({ deltaY: -100 }), true) * back).toBeCloseTo(1);
    expect(zoomFactor(wheel({ deltaY: -3, deltaMode: 1 }), true)).toBeCloseTo(1.1);
  });

  it("não toma por pinça um dente cheio com o Ctrl que o app não viu descer", () => {
    expect(zoomFactor(wheel({ deltaY: -100 }), false)).toBeCloseTo(1.1);
  });

  it("não muda o zoom no movimento lateral", () => {
    expect(zoomFactor(wheel({ deltaX: 80 }), true)).toBe(1);
  });
});

describe("wheelScroll", () => {
  it("deixa com o navegador a rolagem comum", () => {
    expect(wheelScroll(wheel({ deltaY: 100 }), false)).toBeNull();
    expect(wheelScroll(wheel({ deltaX: 40, deltaY: 5 }), true)).toBeNull();
  });

  it("troca o eixo com Shift, tenha o sistema trocado antes ou não", () => {
    expect(wheelScroll(wheel({ deltaY: 100, shiftKey: true }), false)).toEqual({
      left: 100,
      top: 0,
    });
    expect(wheelScroll(wheel({ deltaX: 100, shiftKey: true }), false)).toBeNull();
    expect(wheelScroll(wheel({ deltaX: 100, shiftKey: true }), true)).toEqual({
      left: 0,
      top: 100,
    });
  });

  it("anda na fila de páginas quando elas estão na horizontal", () => {
    expect(wheelScroll(wheel({ deltaY: -100 }), true)).toEqual({ left: -100, top: 0 });
  });
});

describe("PageTurner", () => {
  it("vira a página com um dente que começa na borda", () => {
    const turner = new PageTurner();
    expect(turner.turn(wheel({ deltaY: 100 }), true, 0)).toBe(1);
    expect(turner.turn(wheel({ deltaY: -100 }), true, 1000)).toBe(-1);
  });

  it("não vira com a inércia do giro que rolou até a borda", () => {
    const turner = new PageTurner();
    expect(turner.turn(wheel({ deltaY: 100 }), false, 0)).toBe(0);
    expect(turner.turn(wheel({ deltaY: 100 }), true, 50)).toBe(0);
    expect(turner.turn(wheel({ deltaY: 100 }), true, 100)).toBe(0);
    expect(turner.turn(wheel({ deltaY: 100 }), true, 400)).toBe(1);
  });

  it("não atropela várias páginas num giro só do touchpad", () => {
    const turner = new PageTurner();
    const turns = Array.from({ length: 30 }, (_, index) =>
      turner.turn(wheel({ deltaY: 20 }), true, index * 16),
    );
    expect(turns.filter((turn) => turn !== 0)).toHaveLength(2);
  });
});
