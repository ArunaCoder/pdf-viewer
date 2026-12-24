import { describe, expect, it } from "vitest";

import { NavigationHistory, type ReadingPosition } from "./navigation-history";

const at = (page: number, top = 800): ReadingPosition => ({ page, top, left: 0, scale: "auto" });

describe("NavigationHistory", () => {
  it("volta ao ponto de partida e avança de novo", () => {
    const history = new NavigationHistory();
    history.leave(at(1, 640));
    expect(history.canGoBack).toBe(true);
    expect(history.back(at(10))).toEqual(at(1, 640));
    expect(history.canGoBack).toBe(false);
    expect(history.canGoForward).toBe(true);
    expect(history.forward(at(1, 640))).toEqual(at(10));
    expect(history.canGoForward).toBe(false);
  });

  it("avança para onde se estava, mesmo tendo rolado depois do salto", () => {
    const history = new NavigationHistory();
    history.leave(at(1));
    history.back(at(12, 300));
    expect(history.forward(at(1))).toEqual(at(12, 300));
  });

  it("um salto novo apaga o que havia para avançar", () => {
    const history = new NavigationHistory();
    history.leave(at(1));
    history.back(at(10));
    history.leave(at(1));
    expect(history.canGoForward).toBe(false);
  });

  it("não guarda o mesmo ponto duas vezes nem volta para onde já se está", () => {
    const history = new NavigationHistory();
    history.leave(at(1));
    history.leave(at(1, 800.4));
    expect(history.back(at(5))).toEqual(at(1));
    expect(history.canGoBack).toBe(false);

    history.leave(at(1));
    expect(history.back(at(1))).toBeNull();
    expect(history.canGoForward).toBe(false);
  });

  it("não cresce sem limite", () => {
    const history = new NavigationHistory();
    for (let page = 1; page <= 500; page += 1) history.leave(at(page));
    let steps = 0;
    let here = at(501);
    for (let next = history.back(here); next; next = history.back(here)) {
      here = next;
      steps += 1;
    }
    expect(steps).toBe(100);
  });
});
