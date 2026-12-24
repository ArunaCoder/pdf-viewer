import { describe, expect, it } from "vitest";

import { excerpt, FindResults, type PageMatch } from "./find-results";

/** As ocorrências de `term` em `text`, como o pdf.js as entrega. */
function matchesOf(text: string, term: string): PageMatch[] {
  const matches: PageMatch[] = [];
  for (let index = text.indexOf(term); index >= 0; index = text.indexOf(term, index + 1)) {
    matches.push({ index, length: term.length });
  }
  return matches;
}

function searched(pages: string[], term: string, order = pages.map((_, page) => page)) {
  const results = new FindResults();
  results.restart(pages.length);
  for (const page of order) {
    const text = pages[page] ?? "";
    results.add(page, text, matchesOf(text, term));
  }
  return results;
}

const PAGES = ["um sim", "nada", "sim e sim", "", "sim"];

describe("a lista de ocorrências", () => {
  it("conta as ocorrências e as páginas, e sabe quando acabou", () => {
    const results = new FindResults();
    results.restart(2);
    expect(results.done).toBe(false);
    results.add(0, "sim sim", matchesOf("sim sim", "sim"));
    expect([results.total, results.pagesFound, results.done]).toEqual([2, 1, false]);
    results.add(1, "", []);
    expect([results.total, results.pagesFound, results.done]).toEqual([2, 1, true]);
  });

  it("vai da posição na lista à ocorrência na página, e volta", () => {
    const results = searched(PAGES, "sim");
    const all = Array.from({ length: results.total }, (_, index) => results.at(index));
    expect(all).toEqual([
      { page: 0, match: 0 },
      { page: 2, match: 0 },
      { page: 2, match: 1 },
      { page: 4, match: 0 },
    ]);
    expect(all.map((one) => one && results.positionOf(one))).toEqual([0, 1, 2, 3]);
    expect([results.at(-1), results.at(4)]).toEqual([null, null]);
  });

  it("não inventa posição para o que não achou", () => {
    const results = searched(PAGES, "sim");
    const missing = [
      { page: 1, match: 0 },
      { page: 2, match: 2 },
      { page: -1, match: -1 },
      { page: 9, match: 0 },
    ];
    expect(missing.map((one) => results.positionOf(one))).toEqual([-1, -1, -1, -1]);
    expect(new FindResults().positionOf({ page: 0, match: 0 })).toBe(-1);
  });

  it("a página que chega fora de ordem entra no lugar dela", () => {
    const [ordered, shuffled] = [searched(PAGES, "sim"), searched(PAGES, "sim", [4, 2, 0, 3, 1])];
    const list = (results: FindResults) =>
      Array.from({ length: results.total }, (_, index) => results.at(index));
    expect(list(shuffled)).toEqual(list(ordered));
  });

  it("o que se achou fica até a busca nova chegar à primeira página, mas já não é o fim", () => {
    const results = searched(PAGES, "sim");
    const before = results.generation;
    results.expire();
    expect([results.total, results.stale, results.done]).toEqual([4, true, false]);
    expect(results.generation).toBe(before);
    results.restart(5);
    expect([results.total, results.stale]).toEqual([0, false]);
    expect(results.generation).not.toBe(before);
  });

  it("recomeçar esquece a busca anterior", () => {
    const results = searched(PAGES, "sim");
    results.restart(5);
    expect([results.total, results.pagesFound, results.done]).toEqual([0, 0, false]);
    expect(results.excerptAt(0)).toBeNull();
  });
});

describe("trecho", () => {
  const around = (text: string, term: string) => {
    const [match] = matchesOf(text, term);
    if (!match) throw new Error(`missing ${term}`);
    return excerpt(text, match);
  };

  it("mostra o termo com o que vem antes e depois, cortado entre palavras", () => {
    const text = `A operação de crédito exige a verificação dos limites ${"e das condições ".repeat(20)}`;
    const { before, match, after } = around(text, "verificação");
    expect([before, match]).toEqual(["…de crédito exige a ", "verificação"]);
    expect(after.startsWith(" dos limites e das condições")).toBe(true);
    expect(after).toMatch(/ (e|das|condições)…$/);
    expect(after.length).toBeLessThanOrEqual(111);
  });

  it("o que cabe inteiro não leva reticências", () => {
    expect(around("O prazo final.", "prazo")).toEqual({
      before: "O ",
      match: "prazo",
      after: " final.",
    });
  });

  it("junta de novo os acentos que a busca separa", () => {
    const text = "a sanção da operação".normalize("NFD");
    const [match] = [{ index: text.indexOf("opera"), length: "operação".normalize("NFD").length }];
    expect(excerpt(text, match)).toEqual({ before: "a sanção da ", match: "operação", after: "" });
  });

  it("espaços repetidos e caracteres de controle viram um espaço só", () => {
    const text = "valor   \u0000 total\u00a0\u2003de\u0007 mil";
    expect(around(text, "total")).toEqual({ before: "valor ", match: "total", after: " de mil" });
  });

  it("uma palavra comprida é cortada sem partir um caractere", () => {
    const text = `${"𝒜".repeat(60)}alvo${"𝒜".repeat(200)}`;
    const { before, after } = around(text, "alvo");
    expect(before).toBe(`…${"𝒜".repeat(13)}`);
    expect(before + after, "sem meio caractere nas pontas").not.toMatch(/\p{Cs}/u);
  });

  it("um termo muito longo também é cortado", () => {
    const text = "palavra ".repeat(100);
    const { match } = excerpt(text, { index: 0, length: text.length });
    expect(match.length).toBeLessThanOrEqual(161);
    expect(match.endsWith("palavra…")).toBe(true);
  });
});
