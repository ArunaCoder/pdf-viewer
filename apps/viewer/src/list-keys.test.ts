import { expect, it } from "vitest";

import { listTarget } from "./list-keys";

const walk = (from: number, shape: Parameters<typeof listTarget>[2]) =>
  Object.fromEntries(
    ["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "PageDown", "PageUp", "Home", "End"].map(
      (key) => [key, listTarget(key, from, shape)],
    ),
  );

it("anda item a item, tela a tela e até as pontas", () => {
  expect(walk(10, { count: 40, screen: 8 })).toEqual({
    ArrowDown: 11,
    ArrowUp: 9,
    ArrowRight: null,
    ArrowLeft: null,
    PageDown: 18,
    PageUp: 2,
    Home: 0,
    End: 39,
  });
});

it("com itens lado a lado, para baixo é uma linha e para o lado é um item", () => {
  expect(walk(10, { count: 40, screen: 7, columns: 3 })).toEqual({
    ArrowDown: 13,
    ArrowUp: 7,
    ArrowRight: 11,
    ArrowLeft: 9,
    PageDown: 16,
    PageUp: 4,
    Home: 0,
    End: 39,
  });
});

it("não passa das pontas, e uma lista vazia não leva a lugar nenhum", () => {
  expect(listTarget("ArrowUp", 0, { count: 3, screen: 2 })).toBe(0);
  expect(listTarget("PageDown", 2, { count: 3, screen: 2 })).toBe(2);
  expect(listTarget("ArrowDown", 0, { count: 0, screen: 2 })).toBeNull();
  expect(listTarget("x", 0, { count: 3, screen: 2 })).toBeNull();
});

it("quando nem um item cabe inteiro, PageDown ainda anda", () => {
  expect(listTarget("PageDown", 4, { count: 9, screen: 0 })).toBe(5);
});
