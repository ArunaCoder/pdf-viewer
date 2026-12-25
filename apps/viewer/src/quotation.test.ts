import { describe, expect, it } from "vitest";

import { quotation } from "./quotation";

describe("a citação de um trecho", () => {
  it("traz o texto numa linha só, o arquivo e a página", () => {
    expect(quotation(" o limite\nde  crédito ", "parecer.pdf", ["12"])).toBe(
      '"o limite de crédito" (parecer.pdf, p. 12)',
    );
  });

  it("de uma página a outra, diz a primeira e a última", () => {
    expect(quotation("a", "a.pdf", ["iv", "v", "1"])).toBe('"a" (a.pdf, p. iv-1)');
  });

  it("escreve as letras ligadas da fonte como letras", () => {
    expect(quotation("ﬁscal", "a.pdf", ["1"])).toBe('"fiscal" (a.pdf, p. 1)');
  });
});
