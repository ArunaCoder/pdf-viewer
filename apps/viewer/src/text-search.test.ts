import { describe, expect, it, vi } from "vitest";

import { searchPages, type Term } from "./text-search";

// O buscador é o do pdf.js, de verdade; só a cópia é a que o Node consegue carregar.
vi.mock("./pdfjs", async () => {
  Object.assign(globalThis, { pdfjsLib: await import("pdfjs-dist/legacy/build/pdf.mjs") });
  return { viewerLib: await import("pdfjs-dist/legacy/web/pdf_viewer.mjs") };
});

const LOOSE = { caseSensitive: false, matchDiacritics: false, entireWord: false };
const breathe = async (): Promise<void> => undefined;
const live = (): AbortSignal => new AbortController().signal;

const term = (query: string, options: Partial<Term["options"]> = {}): Term => ({
  query,
  options: { ...LOOSE, ...options },
});

/** Onde o termo está, por página, com o texto que ele cobre. */
async function search(pages: string[], wanted: Term): Promise<Array<[number, number, string]>> {
  const found: Array<[number, number, string]> = [];
  await searchPages(pages, wanted, { signal: live(), breathe }, (page, matches) => {
    for (const { index, length } of matches) {
      found.push([page, index, pages[page]?.slice(index, index + length) ?? ""]);
    }
  });
  return found;
}

describe("procurar um termo em textos soltos", () => {
  it("não diferencia acento nem maiúscula, e diferencia quando se pede", async () => {
    const pages = ["Ação e acao", "", "AÇÃO"];
    expect(await search(pages, term("acao"))).toEqual([
      [0, 0, "Ação"],
      [0, 7, "acao"],
      [2, 0, "AÇÃO"],
    ]);
    const exact = term("Ação", { caseSensitive: true, matchDiacritics: true });
    expect(await search(pages, exact)).toEqual([[0, 0, "Ação"]]);
  });

  it("com palavras inteiras, o pedaço de outra palavra não vale", async () => {
    const found = await search(["sala salada ressala sala"], term("sala", { entireWord: true }));
    expect(found.map(([, index]) => index)).toEqual([0, 20]);
  });

  it("atravessa a quebra de linha e o hífen dela, como na busca no documento", async () => {
    const municipality = await search(["Prefeitura\nMunicipal"], term("prefeitura municipal"));
    expect(municipality).toEqual([[0, 0, "Prefeitura\nMunicipal"]]);
    const taxpayer = await search(["o contri-\nbuinte"], term("contribuinte"));
    expect(taxpayer).toEqual([[0, 2, "contri-\nbuinte"]]);
  });

  it("depois de muitas linhas, a posição ainda é a da palavra", async () => {
    const [first = "", ...rest] = ["Licitação", "", "guarda-", "-chuva", "O limite.", "Sem limite"];
    const text = [first, ...rest].join("\n");
    expect(await search([text], term("limite"))).toEqual([
      [0, text.indexOf("limite"), "limite"],
      [0, text.lastIndexOf("limite"), "limite"],
    ]);
    const lines = "uma palavra\n".repeat(20_000);
    const found = await search([lines], term("palavra"));
    expect(
      found.map(([, index]) => index),
      "nem falta nem se repete nas emendas",
    ).toEqual(Array.from({ length: 20_000 }, (_, line) => line * 12 + 4));
  });

  it("a tabulação e o espaço que não quebra valem um espaço", async () => {
    expect(await search(["João\tda\u00a0Silva"], term("joão da silva"))).toHaveLength(1);
  });

  it("no texto comprido, acha uma vez só o que cai na emenda dos pedaços", async () => {
    const filler = "palavra ".repeat(20_000);
    for (const before of [49_992, 50_000, 49_904, 100_000]) {
      const text = `${filler.slice(0, before)}CNPJ 12.345.678/0001-90 ${filler}`;
      const found = await search([text], term("CNPJ 12.345.678/0001-90"));
      expect(found, `com o termo em ${before}`).toEqual([[0, before, "CNPJ 12.345.678/0001-90"]]);
    }
    expect(await search([filler], term("palavra"))).toHaveLength(20_000);
    expect(
      await search([`${"a".repeat(50_000)}nota`], term("nota", { entireWord: true })),
      "a emenda não faz do fim de uma palavra uma palavra inteira",
    ).toEqual([]);
  });

  it("para na hora quando se desiste", async () => {
    const controller = new AbortController();
    const seen: number[] = [];
    const work = searchPages(
      ["um", "um", "um", "um"],
      term("um"),
      { signal: controller.signal, breathe },
      (page) => {
        seen.push(page);
        if (page === 1) controller.abort(new Error("desistiu"));
      },
    );
    await expect(work).rejects.toThrow("desistiu");
    expect(seen).toEqual([0, 1]);
  });
});
