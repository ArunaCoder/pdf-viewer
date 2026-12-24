import { describe, expect, it } from "vitest";

import { dropIndex } from "./tab-drag";

const boxes = [0, 104, 208, 312].map((left) => ({ left, width: 100 }));

describe("onde a aba arrastada cai", () => {
  it("fica no lugar até cobrir metade da vizinha", () => {
    expect(dropIndex(boxes, 1, 0)).toBe(1);
    expect(dropIndex(boxes, 1, 50)).toBe(1);
    expect(dropIndex(boxes, 1, -50)).toBe(1);
  });

  it("passa uma ou várias vizinhas, para os dois lados", () => {
    expect(dropIndex(boxes, 1, 60)).toBe(2);
    expect(dropIndex(boxes, 0, 312)).toBe(3);
    expect(dropIndex(boxes, 1, -60)).toBe(0);
    expect(dropIndex(boxes, 3, -170)).toBe(1);
  });
});
