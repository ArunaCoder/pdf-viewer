import { describe, expect, it } from "vitest";

import { allText, hasText, samplePages, type TextSource } from "./document-text";

/** Um documento falso; `null` é uma página que falha ao ser lida. */
function source(pages: Array<string | null>): TextSource & { read: number[] } {
  const read: number[] = [];
  return {
    read,
    numPages: pages.length,
    getPage: (page) => {
      read.push(page);
      const text = pages[page - 1];
      if (text === null) return Promise.reject(new Error("unreadable page"));
      const items = [{ type: "beginMarkedContent" }, { str: text, hasEOL: true }, { str: "fim" }];
      const content = { items: text?.trim() ? items : [{ str: text }] };
      return Promise.resolve({ getTextContent: () => Promise.resolve(content) });
    },
  };
}

describe("samplePages", () => {
  it("cobre o documento curto inteiro e espalha a amostra no longo", () => {
    expect(samplePages(3)).toEqual([1, 2, 3]);
    expect(samplePages(0)).toEqual([]);
    expect(samplePages(1500, 4)).toEqual([1, 501, 1000, 1500]);
    expect(samplePages(9, 8)).toHaveLength(8);
  });
});

describe("hasText", () => {
  it("para na primeira página com texto", async () => {
    const pdf = source(["texto", "texto", "texto"]);
    expect(await hasText(pdf)).toBe(true);
    expect(pdf.read).toEqual([1]);
  });

  it("não confunde capa digitalizada com documento digitalizado", async () => {
    expect(await hasText(source([" ", "", "texto"]))).toBe(true);
  });

  it("diz que não há texto sem ler o documento inteiro", async () => {
    const pdf = source(Array.from({ length: 1500 }, () => " "));
    expect(await hasText(pdf)).toBe(false);
    expect(pdf.read.length).toBeLessThanOrEqual(8);
  });

  it("segue adiante quando uma página não se lê", async () => {
    expect(await hasText(source([null, "texto"]))).toBe(true);
  });
});

describe("allText", () => {
  it("junta as páginas na ordem, com as quebras de linha", async () => {
    const pdf = source(["um\0", " ", "três"]);
    expect(await allText(pdf, new AbortController().signal)).toBe("um\nfim\n \ntrês\nfim");
  });

  it("para de ler quando se desiste", async () => {
    const pdf = source(["um", "dois"]);
    const abort = new AbortController();
    const text = allText(pdf, abort.signal);
    abort.abort();
    await expect(text).rejects.toThrow();
    expect(pdf.read).toEqual([1]);
  });
});
