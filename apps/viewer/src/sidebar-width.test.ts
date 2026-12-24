import { expect, it } from "vitest";

import { clampWidth, maxWidth } from "./sidebar-width";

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
