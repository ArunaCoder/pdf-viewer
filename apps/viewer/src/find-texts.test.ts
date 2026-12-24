import { expect, it } from "vitest";

import { formatCount, narrowingNames } from "./find-texts";

it("diz quantas ocorrências há e em quantas páginas", () => {
  expect(formatCount({ total: 1, pagesFound: 1 }, false)).toBe("1 ocorrência em 1 página");
  expect(formatCount({ total: 45_000, pagesFound: 1500 }, false)).toBe(
    "45.000 ocorrências em 1.500 páginas",
  );
});

it("antes do fim da busca, a contagem é parcial", () => {
  expect(formatCount({ total: 1, pagesFound: 1 }, true)).toBe("1 ocorrência até agora…");
});

it("destacar todas não restringe a busca, e por isso não explica a que nada achou", () => {
  const off = { caseSensitive: false, matchDiacritics: false, entireWord: false };
  expect(narrowingNames({ ...off, highlightAll: true })).toEqual([]);
  expect(narrowingNames({ ...off, matchDiacritics: true, highlightAll: true })).toEqual([
    "Diferenciar acentos",
  ]);
});
