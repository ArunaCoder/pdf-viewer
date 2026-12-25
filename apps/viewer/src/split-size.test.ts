import { expect, it } from "vitest";

import { PANE_MIN, STACK_BELOW, shareAt } from "./split-size";

it("a divisória para onde a pessoa a leva, dentro do mínimo de cada lado", () => {
  expect(shareAt(700, 1000, 400)).toBe(0.6);
  expect(shareAt(500, 1000, 400)).toBe(0.5);
  expect(shareAt(-50, 1000, 400)).toBe(0.4);
  expect(shareAt(5000, 1000, 400)).toBe(0.6);
});

it("sem espaço para os dois mínimos, cada um fica com a metade", () => {
  expect(shareAt(10, 200, 150)).toBe(0.5);
  expect(shareAt(190, 200, 150)).toBe(0.5);
});

it("lado a lado, os dois mínimos sempre cabem na janela", () => {
  expect(2 * PANE_MIN.side).toBeLessThan(STACK_BELOW);
});
