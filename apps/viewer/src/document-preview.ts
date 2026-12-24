// A prévia de leitura de um documento .docx ou .odt anexado.
//
// O Rust já leu o arquivo e devolve blocos com tipo — parágrafo, tabela, trecho marcado,
// imagem com o formato conferido pela assinatura. Aqui só se monta o DOM pelo `el`: todo
// texto do documento entra como nó de texto, e nada dele é interpretado como HTML.
//
// O que o Rust não conseguiu ler ou numerar aparece com esse nome, no lugar e no aviso: o
// número de uma cláusula que não se sabe não pode passar por ausente nem por certo.

import { el } from "./dom";
import type {
  DocumentBlock,
  DocumentCell,
  DocumentFootnote,
  DocumentInline,
  DocumentMark,
  DocumentMarker,
  DocumentNotes,
  DocumentOmission,
  DocumentPageRegion,
  DocumentPreview,
} from "./ipc";

const HEADINGS = ["h1", "h2", "h3", "h4", "h5", "h6"] as const;

const SCOPES = {
  all: "",
  first: " da primeira página",
  even: " das páginas pares",
} as const satisfies Record<DocumentPageRegion["scope"], string>;

const UNKNOWN_NUMBER = "nº ?";

interface OmissionText {
  /** O que fica no lugar, dentro do texto. */
  place: string;
  one: string;
  many: string;
}

/** O nome do que fica de fora. O que não está aqui tem aviso próprio. */
const OMISSIONS: Partial<Record<DocumentOmission, OmissionText>> = {
  image: { place: "imagem não exibida", one: "imagem", many: "imagens" },
  drawing: { place: "desenho não exibido", one: "gráfico ou forma", many: "gráficos ou formas" },
  object: {
    place: "objeto não exibido",
    one: "objeto de outro programa",
    many: "objetos de outro programa",
  },
  equation: { place: "equação não exibida", one: "equação", many: "equações" },
  symbol: { place: "símbolo não exibido", one: "símbolo", many: "símbolos" },
  field: {
    place: "valor não calculado",
    one: "valor que o editor calcula ao abrir",
    many: "valores que o editor calcula ao abrir",
  },
  import: {
    place: "conteúdo de outro arquivo não exibido",
    one: "trecho importado de outro arquivo",
    many: "trechos importados de outro arquivo",
  },
  note_text: { place: "nota não exibida", one: "texto de nota", many: "textos de nota" },
  page_region: {
    place: "cabeçalho ou rodapé não exibido",
    one: "cabeçalho ou rodapé",
    many: "cabeçalhos ou rodapés",
  },
  comment: { place: "comentário não exibido", one: "comentário", many: "comentários" },
};

/** O que os blocos citam por posição. */
interface Context {
  images: readonly string[];
  footnotes: readonly DocumentFootnote[];
  /** A chamada para onde cada nota volta: a que levou a ela, ou a primeira do texto. */
  calls: Map<number, HTMLElement>;
  openNote: (index: number) => void;
}

/** O documento pronto para pôr no palco da prévia. */
export function renderDocument(preview: DocumentPreview): HTMLElement {
  const notices = documentNotices(preview.notes);
  const notes: HTMLElement[] = [];
  const context: Context = {
    images: preview.images.map((image) => `data:${image.mimeType};base64,${image.data}`),
    footnotes: preview.footnotes,
    calls: new Map(),
    openNote: (index) => reveal(notes[index]),
  };
  const headers = preview.headers.map((region) =>
    renderRegion("Cabeçalho", "doc-head", region, context),
  );
  const blocks = preview.blocks.map((block) => renderBlock(block, context));
  notes.push(
    ...preview.footnotes.map((note, index) =>
      renderNote(note, context, () => reveal(context.calls.get(index))),
    ),
  );
  return el("div", { class: "preview-doc" }, [
    notices.length > 0
      ? el(
          "ul",
          { class: "doc-notices" },
          notices.map((notice) =>
            el("li", { class: notice.tone === "warning" ? "warning" : "", text: notice.text }),
          ),
        )
      : null,
    el("article", { class: "doc-page" }, [
      ...headers,
      ...blocks,
      notes.length > 0 ? renderSection("Notas", "doc-notes", notes) : null,
      ...preview.footers.map((region) => renderRegion("Rodapé", "doc-foot", region, context)),
    ]),
  ]);
}

export interface Notice {
  tone: "warning" | "info";
  text: string;
}

/** Os avisos da prévia: primeiro o que muda a leitura do texto, depois o que ficou de fora. */
export function documentNotices(notes: DocumentNotes): Notice[] {
  const notices: Notice[] = [];
  const add = (tone: Notice["tone"], text: string): void => {
    notices.push({ tone, text });
  };
  const count = (kind: DocumentOmission): number =>
    notes.omitted.find((omission) => omission.kind === kind)?.count ?? 0;

  if (notes.hasMacros) {
    add(
      "warning",
      "Este documento contém macros. Elas não rodam na pré-visualização; se abrir o arquivo no Word ou no LibreOffice, não habilite o conteúdo.",
    );
  }
  if (notes.truncated) {
    add(
      "warning",
      "O documento passa do limite da pré-visualização, e parte dele não aparece aqui. Abra o arquivo para ler o texto completo.",
    );
  }
  const numbers = count("number");
  if (numbers > 0) {
    const items = numbers === 1 ? "um item" : `${numbers} itens`;
    add(
      "warning",
      `O número de ${items} não pôde ser calculado com certeza e aparece como [${UNKNOWN_NUMBER}]. Confira a numeração no documento original.`,
    );
  }
  if (count("styles") > 0) {
    add(
      "warning",
      "Os estilos do documento não puderam ser lidos, e podem faltar títulos, números de cláusula, cabeçalho e rodapé. Confira no documento original.",
    );
  }
  if (notes.trackedChanges) {
    add(
      "info",
      "O documento tem alterações ainda não aceitas: o que foi incluído aparece sublinhado, e o que foi excluído, riscado. A numeração é a do texto com todas as alterações aceitas.",
    );
  }
  if (count("hidden_text") > 0) {
    add("info", "O documento tem texto que o autor ocultou e que não aparece aqui.");
  }
  const left = notes.omitted.flatMap((omission) => {
    const text = OMISSIONS[omission.kind];
    if (text === undefined) return [];
    return [`${omission.count} ${omission.count === 1 ? text.one : text.many}`];
  });
  if (left.length > 0) add("info", `Não aparecem na pré-visualização: ${enumerate(left)}.`);
  return notices;
}

/** `a`, `a e b`, `a, b e c`. */
function enumerate(items: readonly string[]): string {
  return new Intl.ListFormat("pt-BR", { type: "conjunction" }).format(items);
}

function reveal(target: HTMLElement | undefined): void {
  target?.scrollIntoView({ block: "center" });
  target?.focus({ preventScroll: true });
}

/** Uma parte da folha fora do corpo do texto, com o nome dela em cima. */
function renderSection(name: string, className: string, children: HTMLElement[]): HTMLElement {
  return el("section", { class: `doc-region ${className}`, attrs: { "aria-label": name } }, [
    el("p", { class: "doc-region-name", text: name, attrs: { "aria-hidden": "true" } }),
    ...children,
  ]);
}

function renderRegion(
  name: string,
  className: string,
  region: DocumentPageRegion,
  context: Context,
): HTMLElement {
  return renderSection(
    `${name}${SCOPES[region.scope]}`,
    className,
    region.blocks.map((block) => renderBlock(block, context)),
  );
}

function noteName(note: DocumentFootnote | undefined): string {
  const kind = note?.kind === "endnote" ? "Nota de fim" : "Nota de rodapé";
  return note?.label ? `${kind} ${note.label}` : `${kind} sem número`;
}

function renderNote(note: DocumentFootnote, context: Context, back: () => void): HTMLElement {
  const name = noteName(note);
  return el("div", { class: "doc-note", attrs: { tabindex: "-1", role: "note" } }, [
    el("button", {
      class: "doc-note-back",
      text: note.label ?? "?",
      title: "Voltar ao texto",
      attrs: { type: "button", "aria-label": `${name}: voltar ao texto` },
      on: { click: back },
    }),
    el(
      "div",
      { class: "doc-note-text" },
      note.blocks.map((block) => renderBlock(block, context)),
    ),
  ]);
}

function renderBlock(block: DocumentBlock, context: Context): HTMLElement {
  if (block.type === "text_box") {
    return el(
      "div",
      { class: "doc-box" },
      block.blocks.map((inner) => renderBlock(inner, context)),
    );
  }
  if (block.type === "table") {
    return el("table", { class: "doc-table" }, [
      el(
        "tbody",
        {},
        block.rows.map((row) =>
          el(
            "tr",
            {},
            row.cells.map((cell) => renderCell(cell, context)),
          ),
        ),
      ),
    ]);
  }
  const content = [
    ...renderMarker(block.marker),
    ...block.inlines.map((inline) => renderInline(inline, context)),
  ];
  const align = `align-${block.align}`;
  switch (block.role.kind) {
    case "heading": {
      const tag = HEADINGS[Math.min(Math.max(block.role.level, 1), 6) - 1] ?? "h6";
      return el(tag, { class: `doc-heading ${align}` }, content);
    }
    case "list_item": {
      const item = el("p", { class: `doc-p doc-li ${align}` }, content);
      item.style.setProperty("--level", String(block.role.level));
      return item;
    }
    case "body":
      return el("p", { class: `doc-p ${align}` }, content);
  }
}

/** O marcador e o que o separa do texto, para que os dois também se copiem separados. */
function renderMarker(marker: DocumentMarker | null): Array<HTMLElement | string> {
  if (marker === null) return [];
  if (marker.kind === "unknown") {
    const title = "Número não calculado: confira no documento original";
    const mark = el("span", {
      class: "doc-marker unknown",
      text: `[${UNKNOWN_NUMBER}]`,
      title,
      attrs: { role: "img", "aria-label": title },
    });
    return [mark, " "];
  }
  const label = el("span", { class: `doc-marker gap-${marker.gap}`, text: marker.text });
  return marker.gap === "none" ? [label] : [label, " "];
}

function renderCell(cell: DocumentCell, context: Context): HTMLElement {
  const td = el(
    "td",
    {},
    cell.blocks.map((block) => renderBlock(block, context)),
  );
  if (cell.colSpan > 1) td.colSpan = cell.colSpan;
  if (cell.rowSpan > 1) td.rowSpan = cell.rowSpan;
  return td;
}

function renderInline(inline: DocumentInline, context: Context): Node | string | null {
  switch (inline.type) {
    case "text":
      return inline.marks.length === 0 ? inline.text : renderText(inline.text, inline.marks);
    case "break":
      return el("br");
    case "image": {
      const src = context.images[inline.index];
      return src === undefined ? null : el("img", { class: "doc-image", attrs: { src, alt: "" } });
    }
    case "note":
      return renderCall(inline.index, context);
    case "page_number":
      return renderPlace("nº da página");
    case "page_count":
      return renderPlace("total de páginas");
    case "link_target":
      return el("span", { class: "doc-link-target", text: ` (${inline.address})` });
    case "omitted":
      return renderPlace(OMISSIONS[inline.kind]?.place ?? UNKNOWN_NUMBER);
  }
}

/** A chamada de uma nota, que leva a ela. */
function renderCall(index: number, context: Context): HTMLElement {
  const note = context.footnotes[index];
  const call = el("button", {
    class: "doc-note-call",
    text: note?.label ?? "nota",
    attrs: { type: "button", "aria-label": noteName(note) },
    on: {
      click: () => {
        context.calls.set(index, call);
        context.openNote(index);
      },
    },
  });
  if (!context.calls.has(index)) context.calls.set(index, call);
  return call;
}

/** Um trecho com marcas; a inclusão e a exclusão são ditas também a quem ouve a tela. */
function renderText(text: string, marks: readonly DocumentMark[]): HTMLElement {
  const tag = marks.includes("deleted") ? "del" : marks.includes("inserted") ? "ins" : "span";
  return el(tag, { class: marks.map((mark) => `m-${mark}`).join(" "), text });
}

/** A marca do que o documento tem naquele lugar e a prévia não mostra. */
function renderPlace(text: string): HTMLElement {
  return el("span", { class: "doc-place", text: `[${text}]` });
}
