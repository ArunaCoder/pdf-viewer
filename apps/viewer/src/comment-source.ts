// De onde vêm os comentários do painel: as anotações do arquivo, lidas pelo pdf.js, com o que
// se fez, mudou ou apagou desde que ele abriu por cima.

import { withLocalZone } from "./annotation-data";
import type { AnnotationKind } from "./annotation-style";
import type { EditedMark } from "./annotations";
import {
  type Comment,
  commentsFrom,
  type Mark,
  type MarkDate,
  type MarkKind,
} from "./comment-list";
import { quoteUnder, type TextPiece, type Word, wordsOf } from "./comment-quotes";
import { el } from "./dom";
import { formatDate } from "./format";
import { type PDFDocumentProxy, type PDFPageProxy, pdfjsLib } from "./pdfjs";

/** O que se anotou desde que o documento abriu. */
export interface Edits {
  edits(): EditedMark[];
  isDeleted(id: string): boolean;
}

const { AnnotationType: Type } = pdfjsLib;

/** O clipe de arquivo fica de fora: ele está no painel de anexos. */
const KINDS: ReadonlyMap<number, MarkKind> = new Map<number, MarkKind>([
  [Type.TEXT, "note"],
  [Type.FREETEXT, "text"],
  [Type.HIGHLIGHT, "highlight"],
  [Type.UNDERLINE, "underline"],
  [Type.SQUIGGLY, "underline"],
  [Type.STRIKEOUT, "strikeout"],
  [Type.INK, "drawing"],
  [Type.LINE, "shape"],
  [Type.SQUARE, "shape"],
  [Type.CIRCLE, "shape"],
  [Type.POLYGON, "shape"],
  [Type.POLYLINE, "shape"],
  [Type.STAMP, "image"],
  [Type.CARET, "insertion"],
]);

const EDITED_KINDS: Record<AnnotationKind, MarkKind> = {
  highlight: "highlight",
  text: "text",
  drawing: "drawing",
  image: "image",
};

/** O nome de quem assina, em caracteres; o arquivo pode trazer um sem fim. */
const MAX_AUTHOR = 200;

/** Os bits de `/F` que tiram a anotação da tela. */
const HIDDEN = 2 | 32;

/** Os campos da anotação que o painel usa, como o pdf.js os entrega. */
interface AnnotationData {
  id: string;
  pageIndex: number;
  annotationType: number;
  annotationFlags: number;
  rect: [number, number, number, number];
  color: ArrayLike<number> | null;
  quadPoints?: ArrayLike<number> | null;
  titleObj?: { str: string } | null;
  contentsObj?: { str: string } | null;
  /** As linhas que a aparência da anotação mostra. */
  textContent?: string[] | null;
  creationDate?: string | null;
  modificationDate?: string | null;
  inReplyTo?: string | null;
  replyType?: string | null;
  state?: string | null;
}

export class CommentSource {
  private file: Promise<Mark[]> | null = null;
  private readonly pages = new Map<number, Promise<PDFPageProxy>>();
  private readonly words = new Map<number, Promise<Word[]>>();

  constructor(
    private readonly pdf: PDFDocumentProxy,
    private readonly edits: Edits,
  ) {}

  /** Os comentários como o documento está agora, na ordem de leitura. */
  async list(): Promise<Comment[]> {
    const file = await this.fileMarks();
    const edited = new Map(this.edits.edits().map((mark) => [mark.id, mark]));
    const stored = file
      .filter(({ id }) => !this.edits.isDeleted(id))
      .map((mark) => {
        const change = edited.get(mark.id);
        if (!change) return mark;
        edited.delete(mark.id);
        return {
          ...mark,
          rect: change.rect,
          text: change.text ?? mark.text,
          color: change.color ?? mark.color,
          quads: change.quads ?? mark.quads,
        };
      });
    const marks = [...stored, ...[...edited.values()].map(markOf)];
    return commentsFrom(marks, await this.rotationsOf(marks));
  }

  /** O texto da página debaixo do realce, do sublinhado ou do riscado; vazio nos outros. */
  async quoteOf({ page, quads }: Mark): Promise<string> {
    return quads && quads.length >= 8 ? quoteUnder(await this.wordsIn(page), quads) : "";
  }

  /** As anotações do arquivo são lidas uma vez, na primeira consulta. A falha não se guarda. */
  private fileMarks(): Promise<Mark[]> {
    this.file ??= this.pdf
      .getAnnotationsByType(new Set(KINDS.keys()), new Set())
      .then((found) => (found ?? []) as AnnotationData[])
      .catch((error: unknown) => this.pageByPage(error))
      .then((found) => found.flatMap((data) => fromFile(data) ?? []))
      .catch((error: unknown) => {
        this.file = null;
        throw error;
      });
    return this.file;
  }

  /**
   * Uma página ilegível derruba a leitura do documento inteiro; uma por uma, perde-se só a dela.
   * Se nenhuma se lê, o motivo é o de antes.
   */
  private async pageByPage(reason: unknown): Promise<AnnotationData[]> {
    const found: AnnotationData[] = [];
    let readable = false;
    for (let number = 1; number <= this.pdf.numPages; number += 1) {
      const page = await this.pageAt(number).catch(() => null);
      const annotations = (await page?.getAnnotations().catch(() => null)) ?? null;
      if (!annotations) continue;
      readable = true;
      found.push(
        ...annotations.map((data: AnnotationData) => ({ ...data, pageIndex: number - 1 })),
      );
    }
    if (!readable) throw reason;
    return found;
  }

  private async rotationsOf(marks: readonly Mark[]): Promise<Map<number, number>> {
    const numbers = [...new Set(marks.map(({ page }) => page))];
    const pairs = numbers.map(async (number): Promise<[number, number]> => {
      const page = await this.pageAt(number).catch(() => null);
      return [number, page?.rotate ?? 0];
    });
    return new Map(await Promise.all(pairs));
  }

  private pageAt(number: number): Promise<PDFPageProxy> {
    return kept(this.pages, number, () => this.pdf.getPage(number));
  }

  private wordsIn(number: number): Promise<Word[]> {
    return kept(this.words, number, async () => {
      const page = await this.pageAt(number);
      const { items } = await page.getTextContent();
      return wordsOf(
        items.filter((item): item is TextPiece & typeof item => "str" in item),
        measure,
      );
    });
  }
}

/** O valor de `key`, buscado na primeira vez. */
function kept<K, V>(cache: Map<K, V>, key: K, make: () => V): V {
  const found = cache.get(key);
  if (found !== undefined) return found;
  const made = make();
  cache.set(key, made);
  return made;
}

let ruler: CanvasRenderingContext2D | null = null;

/** A largura do texto numa fonte comum: as proporções entre as letras bastam aqui. */
function measure(text: string): number {
  ruler ??= el("canvas").getContext("2d");
  return ruler?.measureText(text).width ?? text.length;
}

function fromFile(data: AnnotationData): Mark | null {
  const kind = KINDS.get(data.annotationType);
  if (!kind) return null;
  const inReplyTo = data.inReplyTo ?? null;
  // A resposta costuma vir escondida: quem a mostra é a lista, e não a página.
  if (inReplyTo === null && (data.annotationFlags & HIDDEN) !== 0) return null;
  return {
    id: data.id,
    page: data.pageIndex + 1,
    kind,
    author: data.titleObj?.str.trim().slice(0, MAX_AUTHOR) ?? "",
    date: dateOf(data.modificationDate ?? data.creationDate ?? null),
    // Há quem grave a caixa de texto só com a aparência, sem repetir o que está escrito.
    text: data.contentsObj?.str || (data.textContent?.join("\n") ?? ""),
    color: data.color ? pdfjsLib.Util.makeHexColor(...rgb(data.color)) : null,
    rect: data.rect,
    quads: data.quadPoints ?? null,
    inReplyTo,
    grouped: data.replyType === "Group",
    state: data.state ?? null,
  };
}

function rgb(color: ArrayLike<number>): [number, number, number] {
  return [color[0] ?? 0, color[1] ?? 0, color[2] ?? 0];
}

function markOf({ id, born, page, kind, text, color, rect, quads }: EditedMark): Mark {
  return {
    id,
    page,
    kind: EDITED_KINDS[kind],
    author: born?.author ?? "",
    date: born && { text: formatDate(born.date) ?? "", time: born.date.getTime() },
    text: text ?? "",
    color,
    rect,
    quads,
  };
}

function dateOf(raw: string | null): MarkDate | null {
  if (raw === null) return null;
  const date = pdfjsLib.PDFDateString.toDateObject(withLocalZone(raw));
  const text = formatDate(date);
  return date && text !== null ? { text, time: date.getTime() } : null;
}
