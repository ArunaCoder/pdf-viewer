import { describe, expect, it } from "vitest";

import { dropIndex, move } from "./list-order";

describe("ordem da lista", () => {
  it("leva o item ao lugar pedido, para cima e para baixo", () => {
    const list = ["a", "b", "c", "d"];
    expect(move(list, 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(move(list, 3, 0)).toEqual(["d", "a", "b", "c"]);
    expect(move(list, 1, 1)).toEqual(list);
    expect(list, "a lista de quem chama não muda").toEqual(["a", "b", "c", "d"]);
  });

  it("a linha cai depois das que têm o meio acima do ponteiro", () => {
    const middles = [20, 60, 100];
    expect(dropIndex(middles, 0)).toBe(0);
    expect(dropIndex(middles, 61)).toBe(2);
    expect(dropIndex(middles, 400)).toBe(3);
    expect(dropIndex([], 10)).toBe(0);
  });
});
