import { describe, expect, it, vi } from "vitest";

import { documentNotices, renderDocument } from "./document-preview";
import type { DocumentBlock, DocumentInline, DocumentNotes, DocumentPreview } from "./ipc";

const NO_NOTES: DocumentNotes = {
  hasMacros: false,
  trackedChanges: false,
  omitted: [],
  truncated: false,
};

function render(parts: Partial<DocumentPreview>): HTMLElement {
  return renderDocument({
    format: "docx",
    headers: [],
    blocks: [],
    footers: [],
    footnotes: [],
    images: [],
    notes: NO_NOTES,
    ...parts,
  });
}

type Paragraph = Extract<DocumentBlock, { type: "paragraph" }>;

function paragraph(inlines: DocumentInline[], more: Partial<Paragraph> = {}): Paragraph {
  return {
    type: "paragraph",
    role: { kind: "body" },
    marker: null,
    align: "start",
    inlines,
    ...more,
  };
}

const text = (value: string): DocumentInline => ({ type: "text", text: value, marks: [] });

describe("renderDocument", () => {
  it("põe o texto do documento como texto, nunca como HTML", () => {
    const hostile = '<img src=x onerror="alert(1)">';
    const root = render({
      headers: [{ scope: "all", blocks: [paragraph([text(hostile)])] }],
      blocks: [
        paragraph(
          [
            { type: "text", text: hostile, marks: ["bold"] },
            { type: "note", index: 0 },
          ],
          {
            marker: { kind: "label", text: hostile, gap: "tab" },
          },
        ),
      ],
      footnotes: [{ kind: "footnote", label: hostile, blocks: [] }],
    });
    expect(root.querySelector("img")).toBeNull();
    expect(root.querySelector(".m-bold")?.textContent).toBe(hostile);
    expect(root.querySelector(".doc-marker")?.textContent).toBe(hostile);
    expect(root.querySelector(".doc-note-call")?.textContent).toBe(hostile);
  });

  it("desenha títulos, itens de lista com marcador e alinhamento", () => {
    const root = render({
      blocks: [
        paragraph([text("Título")], { role: { kind: "heading", level: 9 }, align: "center" }),
        paragraph([text("item"), { type: "break" }], {
          role: { kind: "list_item", level: 2 },
          marker: { kind: "label", text: "1.a)", gap: "tab" },
        }),
      ],
    });
    const heading = root.querySelector("h6");
    expect(heading?.classList.contains("align-center")).toBe(true);
    const item = root.querySelector<HTMLElement>(".doc-li");
    expect(item?.querySelector(".doc-marker")?.textContent).toBe("1.a)");
    expect(item?.textContent, "marcador e texto se copiam separados").toBe("1.a) item");
    expect(item?.style.getPropertyValue("--level")).toBe("2");
    expect(item?.querySelector("br")).not.toBeNull();
  });

  it("junta o marcador ao texto quando o documento junta", () => {
    const root = render({
      blocks: [
        paragraph([text(".1 Prazo")], { marker: { kind: "label", text: "1", gap: "none" } }),
      ],
    });
    expect(root.querySelector(".doc-p")?.textContent).toBe("1.1 Prazo");
  });

  it("diz que o número não é conhecido em vez de deixar o item sem ele", () => {
    const root = render({
      blocks: [
        paragraph([text("Multa")], {
          role: { kind: "heading", level: 1 },
          marker: { kind: "unknown" },
        }),
      ],
    });
    const marker = root.querySelector("h1 .doc-marker");
    expect(marker?.textContent).toBe("[nº ?]");
    expect(marker?.getAttribute("aria-label")).toBe(
      "Número não calculado: confira no documento original",
    );
  });

  it("marca o que foi incluído e o que foi excluído, também para leitor de tela", () => {
    const root = render({
      blocks: [
        paragraph([
          { type: "text", text: "30", marks: ["bold", "deleted"] },
          { type: "text", text: "60", marks: ["inserted"] },
          { type: "text", text: "2", marks: ["superscript"] },
        ]),
      ],
    });
    expect(root.querySelector("del.m-bold.m-deleted")?.textContent).toBe("30");
    expect(root.querySelector("ins.m-inserted")?.textContent).toBe("60");
    expect(root.querySelector("span.m-superscript")?.textContent).toBe("2");
  });

  it("deixa no lugar a marca do que não mostra", () => {
    const root = render({
      blocks: [
        paragraph([
          { type: "omitted", kind: "equation" },
          { type: "omitted", kind: "number" },
          { type: "page_number" },
          { type: "page_count" },
        ]),
        { type: "text_box", blocks: [paragraph([text("na caixa")])] },
      ],
    });
    expect([...root.querySelectorAll(".doc-place")].map((place) => place.textContent)).toEqual([
      "[equação não exibida]",
      "[nº ?]",
      "[nº da página]",
      "[total de páginas]",
    ]);
    expect(root.querySelector(".doc-box")?.textContent).toBe("na caixa");
  });

  it("escreve o endereço do link ao lado do texto, sem fazer dele um link", () => {
    const root = render({
      blocks: [
        paragraph([
          text("clique aqui"),
          { type: "link_target", address: "https://exemplo.invalido/<b>" },
        ]),
      ],
    });
    expect(root.querySelector("p")?.textContent).toBe("clique aqui (https://exemplo.invalido/<b>)");
    expect(root.querySelector("a, b, button")).toBeNull();
  });

  it("nomeia cabeçalho, rodapé e notas, na ordem da folha", () => {
    const blocks = [paragraph([text("x")])];
    const root = render({
      headers: [
        { scope: "first", blocks },
        { scope: "all", blocks },
      ],
      blocks,
      footers: [{ scope: "even", blocks }],
      footnotes: [{ kind: "endnote", label: null, blocks }],
    });
    const names = [...root.querySelectorAll("section")].map((section) =>
      section.getAttribute("aria-label"),
    );
    expect(names).toEqual([
      "Cabeçalho da primeira página",
      "Cabeçalho",
      "Notas",
      "Rodapé das páginas pares",
    ]);
  });

  it("leva da chamada à nota e de volta ao texto", () => {
    const root = render({
      blocks: [
        paragraph([text("a"), { type: "note", index: 0 }]),
        paragraph([text("b"), { type: "note", index: 0 }]),
      ],
      footnotes: [{ kind: "footnote", label: "1", blocks: [paragraph([text("ressalva")])] }],
    });
    document.body.append(root);
    // O jsdom não rola a página.
    Element.prototype.scrollIntoView = vi.fn();
    const [first, second] = root.querySelectorAll<HTMLButtonElement>(".doc-note-call");
    const back = root.querySelector<HTMLButtonElement>(".doc-note-back");
    expect(first?.getAttribute("aria-label")).toBe("Nota de rodapé 1");
    back?.click();
    expect(document.activeElement, "quem chegou à nota rolando volta à primeira chamada").toBe(
      first,
    );
    second?.click();
    expect(document.activeElement?.className).toBe("doc-note");
    expect(document.activeElement?.textContent).toBe("1ressalva");
    back?.click();
    expect(document.activeElement, "volta à chamada que levou à nota").toBe(second);
    root.remove();
  });

  it("monta a tabela com as mesclas e as imagens pela posição", () => {
    const content = paragraph([
      { type: "image", index: 0 },
      { type: "image", index: 7 },
    ]);
    const root = render({
      blocks: [
        { type: "table", rows: [{ cells: [{ colSpan: 2, rowSpan: 3, blocks: [content] }] }] },
      ],
      images: [{ mimeType: "image/png", data: "iVBORw0KGgo=" }],
    });
    const cell = root.querySelector("td");
    expect(cell?.colSpan).toBe(2);
    expect(cell?.rowSpan).toBe(3);
    const images = root.querySelectorAll("img");
    expect(images).toHaveLength(1);
    expect(images[0]?.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
  });
});

describe("documentNotices", () => {
  it("avisa primeiro o que muda a leitura do texto", () => {
    const notices = documentNotices({
      hasMacros: true,
      trackedChanges: true,
      omitted: [
        { kind: "number", count: 3 },
        { kind: "image", count: 2 },
        { kind: "equation", count: 1 },
        { kind: "comment", count: 1 },
        { kind: "hidden_text", count: 4 },
      ],
      truncated: true,
    });
    expect(notices.map((notice) => notice.tone)).toEqual([
      "warning",
      "warning",
      "warning",
      "info",
      "info",
      "info",
    ]);
    expect(notices[2]?.text).toBe(
      "O número de 3 itens não pôde ser calculado com certeza e aparece como [nº ?]. Confira a numeração no documento original.",
    );
    expect(notices[5]?.text).toBe(
      "Não aparecem na pré-visualização: 2 imagens, 1 equação e 1 comentário.",
    );
  });

  it("avisa que os estilos se perderam", () => {
    const [notice] = documentNotices({ ...NO_NOTES, omitted: [{ kind: "styles", count: 1 }] });
    expect(notice?.tone).toBe("warning");
    expect(notice?.text).toContain("números de cláusula");
  });

  it("não diz nada do documento completo e sem macro", () => {
    expect(documentNotices(NO_NOTES)).toEqual([]);
  });
});
