// A anotação que está num ponto da página: a que se criou agora ou a que veio no arquivo.

import { type PageRect, quadPoints, quadsContain } from "./annotation-boxes";
import type { AnnotationKind } from "./annotation-style";
import { type PDFViewer, pdfjsLib } from "./pdfjs";
import type { EditableElement, Editor, EditorManager, PageView } from "./pdfjs-editor";

const { AnnotationEditorType: Mode } = pdfjsLib;

/** Uma anotação da página, como o menu do botão direito a vê. */
export interface AnnotationTarget {
  readonly uid: string;
  readonly kind: AnnotationKind;
  readonly color: string | null;
  /** O comentário preso a ela; vazio se não há. */
  readonly comment: string;
}

export const KINDS: ReadonlyMap<number, AnnotationKind> = new Map<number, AnnotationKind>([
  [Mode.HIGHLIGHT, "highlight"],
  [Mode.FREETEXT, "text"],
  [Mode.INK, "drawing"],
  [Mode.STAMP, "image"],
]);

type Point = readonly [number, number];

/** A folga do clique, em pontos: um risco fino ainda se acerta. */
const SLACK = 2;

/** A anotação que está num ponto da janela; a de cima, se houver mais de uma. */
export function annotationAt(
  manager: EditorManager,
  viewer: PDFViewer,
  container: HTMLElement,
  { x, y }: { x: number; y: number },
): AnnotationTarget | null {
  const sheet = document
    .elementsFromPoint(x, y)
    .find((node) => node.matches(".page") && container.contains(node));
  const canvas = sheet?.querySelector(".canvasWrapper")?.getBoundingClientRect();
  if (!(sheet instanceof HTMLElement) || !canvas) return null;
  const pageIndex = Number(sheet.dataset.pageNumber) - 1;
  const pageView: PageView = viewer.getPageView(pageIndex);
  const point = pageView.viewport.convertToPdfPoint(x - canvas.left, y - canvas.top);
  return editorAt(manager, pageIndex, point) ?? elementAt(manager, pageView, point);
}

function editorAt(
  manager: EditorManager,
  pageIndex: number,
  point: Point,
): AnnotationTarget | null {
  const editor = [...manager.getEditors(pageIndex)]
    .reverse()
    .find((candidate) => !candidate.deleted && !candidate.isEmpty() && isUnder(candidate, point));
  return editor ? targetOf(editor) : null;
}

/** As do arquivo que ainda não foram carregadas para edição. */
function elementAt(
  manager: EditorManager,
  { annotationLayer }: PageView,
  point: Point,
): AnnotationTarget | null {
  const elements: EditableElement[] = [
    ...(annotationLayer?.annotationLayer?.getEditableAnnotations() ?? []),
  ];
  const found = elements
    .reverse()
    .find(
      ({ data }) =>
        !manager.isDeletedAnnotationElement(data.id) && covers(data.rect, data.quadPoints, point),
    );
  const kind = found && KINDS.get(found.annotationEditorType);
  if (!kind) return null;
  const { id, color, contentsObj } = found.data;
  return { uid: id, kind, color: color ? hex(color) : null, comment: contentsObj?.str ?? "" };
}

export function targetOf(editor: Editor): AnnotationTarget | null {
  const kind = KINDS.get(editor.mode);
  if (!kind) return null;
  const { uid, color, comment } = editor;
  return { uid, kind, color: color ?? null, comment: comment?.text ?? "" };
}

function isUnder(editor: Editor, point: Point): boolean {
  const quads = (editor.serialize() ?? editor._initialData)?.quadPoints;
  return covers(editor.getPDFRect(), quads, point);
}

/** O realce é só as linhas dele; o resto, o retângulo inteiro. */
function covers(
  rect: PageRect,
  quads: ArrayLike<number> | null | undefined,
  point: Point,
): boolean {
  const shape = quads && quads.length >= 8 ? quads : quadPoints([rect]);
  return quadsContain(shape, point, SLACK);
}

function hex(color: ArrayLike<number>): string {
  return `#${Array.from(color, (channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}
