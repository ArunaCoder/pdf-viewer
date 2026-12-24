// O texto selecionado no documento, na forma em que ele se realça: as linhas de cada página.

import { type Box, lineBoxes, type PageRect } from "./annotation-boxes";
import type { PDFViewer } from "./pdfjs";
import type { EditorLayer, EditorManager, PageView } from "./pdfjs-editor";

export interface SelectedLines {
  layer: EditorLayer;
  /** Uma por linha, no espaço da página. */
  rects: PageRect[];
  text: string;
}

/** O trecho selecionado em `container`; `null` se não há, ou se é de outro lugar da janela. */
export function selectedRange(container: HTMLElement): Range | null {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  return container.contains(range.commonAncestorContainer) ? range : null;
}

/**
 * As linhas do trecho em cada página. `null` quando ele passa por página que não está
 * desenhada, em que não se sabe onde o texto está.
 */
export function selectedLines(
  range: Range,
  manager: EditorManager,
  viewer: PDFViewer,
  container: HTMLElement,
): SelectedLines[] | null {
  const parts: SelectedLines[] = [];
  for (const sheet of container.querySelectorAll<HTMLElement>(".page")) {
    if (!range.intersectsNode(sheet)) continue;
    const pageIndex = Number(sheet.dataset.pageNumber) - 1;
    const layer = manager.getLayer(pageIndex);
    const textLayer = sheet.querySelector(".textLayer");
    const canvas = sheet.querySelector(".canvasWrapper")?.getBoundingClientRect();
    if (!layer || !textLayer || !canvas) return null;
    const { viewport }: PageView = viewer.getPageView(pageIndex);
    const { boxes, text } = textIn(textLayer, range);
    const rects = lineBoxes(boxes).map(
      (box): PageRect => [
        ...viewport.convertToPdfPoint(box.left - canvas.left, box.top - canvas.top),
        ...viewport.convertToPdfPoint(box.right - canvas.left, box.bottom - canvas.top),
      ],
    );
    if (rects.length > 0) parts.push({ layer, rects, text });
  }
  return parts;
}

/** O texto da camada que está no trecho, e onde ele está na janela. */
function textIn(layer: Element, range: Range): { boxes: Box[]; text: string } {
  const boxes: Box[] = [];
  const texts: string[] = [];
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!range.intersectsNode(node) || !node.textContent?.trim()) continue;
    const piece = document.createRange();
    piece.selectNodeContents(node);
    if (node === range.startContainer) piece.setStart(node, range.startOffset);
    if (node === range.endContainer) piece.setEnd(node, range.endOffset);
    if (piece.collapsed) continue;
    boxes.push(...piece.getClientRects());
    texts.push(piece.toString());
  }
  return { boxes, text: texts.join(" ") };
}
