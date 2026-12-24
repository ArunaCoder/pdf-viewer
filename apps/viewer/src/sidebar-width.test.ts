import { beforeEach, describe, expect, it } from "vitest";

import { clampWidth, maxWidth, storedSidebarWidth } from "./sidebar-width";

beforeEach(() => localStorage.clear());

describe("limites da largura", () => {
  it("deixa a maior parte da janela com o documento", () => {
    expect(maxWidth(1920)).toBe(420);
    expect(maxWidth(720)).toBe(288);
    expect(maxWidth(300), "numa janela minúscula, o mínimo vence").toBe(200);
  });

  it("não sai dos limites e fica em pixels inteiros", () => {
    expect([clampWidth(50, 1360), clampWidth(900, 1360), clampWidth(251.4, 1360)]).toEqual([
      200, 420, 251,
    ]);
  });
});

describe("largura guardada", () => {
  it("sem escolha, ou com um valor que não é número, vale a do tema", () => {
    expect(storedSidebarWidth()).toBeNull();
    localStorage.setItem("violeta.sidebar-width", "larga");
    expect(storedSidebarWidth()).toBeNull();
  });

  it("um valor fora dos limites volta para dentro deles", () => {
    localStorage.setItem("violeta.sidebar-width", "9000");
    expect(storedSidebarWidth()).toBe(420);
  });
});
