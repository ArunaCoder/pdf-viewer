import { describe, expect, it } from "vitest";

import { scaleFromText, ZOOM_RANGE } from "./zoom";

describe("zoom digitado", () => {
  it("aceita o número como a pessoa o escreve", () => {
    expect(["125", "125%", " 125 % ", "87,5", "87.5%"].map(scaleFromText)).toEqual([
      1.25, 1.25, 1.25, 0.875, 0.875,
    ]);
  });

  it("vai até os limites, e não além deles", () => {
    expect([scaleFromText("10"), scaleFromText("2500")]).toEqual([0.1, 25]);
    expect([scaleFromText("9"), scaleFromText("2501"), scaleFromText("0")]).toEqual([
      null,
      null,
      null,
    ]);
    expect(ZOOM_RANGE).toBe("Digite um zoom de 10% a 2500%.");
  });

  it("recusa o que não é um zoom", () => {
    for (const text of ["", "%", "abc", "-50", "1.2.3", "1e2", "50%%"]) {
      expect(scaleFromText(text), text).toBeNull();
    }
  });
});
