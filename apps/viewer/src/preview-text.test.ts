import { describe, expect, it } from "vitest";

import { renderDocument } from "./document-preview";
import type { DocumentBlock, DocumentInline, DocumentMarker, DocumentPreview } from "./ipc";
import { documentText, rangeOf, shownText } from "./preview-text";

const text = (value: string, marks: Array<"bold" | "italic"> = []): DocumentInline => ({
  type: "text",
  text: value,
  marks,
});

function paragraph(inlines: DocumentInline[], marker: DocumentMarker | null = null): DocumentBlock {
  return { type: "paragraph", role: { kind: "body" }, marker, align: "start", inlines };
}

const cell = (value: string) => ({ colSpan: 1, rowSpan: 1, blocks: [paragraph([text(value)])] });

/** Um pouco de cada coisa que a prévia monta. */
const EVERYTHING: DocumentPreview = {
  format: "docx",
  headers: [{ scope: "all", blocks: [paragraph([text("Prefeitura")])] }],
  blocks: [
    {
      type: "paragraph",
      role: { kind: "heading", level: 1 },
      marker: { kind: "label", text: "1.", gap: "tab" },
      align: "center",
      inlines: [text("Contra", ["bold"]), text("to "), text("nº 7", ["bold", "italic"])],
    },
    paragraph(
      [
        text("o contri\u00adbuinte"),
        { type: "note", index: 0 },
        text(" paga"),
        { type: "break" },
        { type: "omitted", kind: "image" },
        { type: "page_number" },
        text("no prazo"),
        { type: "link_target", address: "https://exemplo.gov.br" },
      ],
      { kind: "unknown" },
    ),
    paragraph([text("colado")], { kind: "label", text: "a)", gap: "none" }),
    { type: "table", rows: [{ cells: [cell("CNPJ"), cell("12.345")] }] },
    { type: "text_box", blocks: [paragraph([text("na caixa")])] },
    paragraph([]),
  ],
  footers: [{ scope: "first", blocks: [paragraph([text("rodapé")])] }],
  footnotes: [{ kind: "footnote", label: "1", blocks: [paragraph([text("a nota")])] }],
  images: [],
  notes: { hasMacros: false, trackedChanges: true, omitted: [], truncated: true },
};

describe("o texto da prévia de um documento", () => {
  it("é o que o autor escreveu, sem o que o app põe no lugar do que falta", () => {
    expect(documentText(EVERYTHING).split("\n")).toEqual([
      "Prefeitura",
      "1. Contrato nº 7",
      " o contribuinte paga",
      "no prazo (https://exemplo.gov.br)",
      "a)colado",
      "CNPJ",
      "12.345",
      "na caixa",
      "",
      "a nota",
      "rodapé",
      "",
    ]);
  });

  it("é o mesmo dos blocos e da tela, para a ocorrência cair no lugar certo", () => {
    expect(shownText(renderDocument(EVERYTHING)).text).toBe(documentText(EVERYTHING));
  });

  it("acha na tela o trecho, ainda que ele atravesse formatações, a nota e o que não se vê", () => {
    const shown = shownText(renderDocument(EVERYTHING));
    const covered = (words: string): string | undefined =>
      rangeOf(shown, { index: shown.text.indexOf(words), length: words.length })?.toString();
    expect(covered("Contrato nº 7")).toBe("Contrato nº 7");
    expect(covered("contribuinte")).toBe("contri\u00adbuinte");
    expect(covered("contribuinte paga")).toBe("contri\u00adbuinte1 paga");
    expect(covered("rodapé")).toBe("rodapé");
    expect(rangeOf({ text: "", segments: [] }, { index: 0, length: 1 })).toBeNull();
  });
});
