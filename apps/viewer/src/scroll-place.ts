// Onde a rolagem de um documento está, contada em páginas, e como levá-la a outro lugar. É o que
// um documento precisa oferecer para rolar junto com outro (`linked-scroll.ts`), em qualquer modo
// de rolagem.

import type { ScrollPane } from "./linked-scroll";
import { offsetOf, placeAt, type Sheets, startOf } from "./page-place";
import { type PDFViewer, viewerLib } from "./pdfjs";

/** Quanto falta, em páginas, para a seguinte já contar: o pdf.js para um fio antes dela. */
const NEARLY = 0.02;

export class ScrollPlace implements ScrollPane {
  constructor(
    private readonly container: HTMLElement,
    private readonly viewer: PDFViewer,
  ) {}

  get place(): number | null {
    const { container, viewer } = this;
    if (container.clientWidth === 0 || viewer.pagesCount === 0) return null;
    if (viewer.scrollMode !== viewerLib.ScrollMode.PAGE) return placeAt(this.sheets, this.offset);
    const { first, count } = this.shownPages;
    return first + (container.scrollTop / container.scrollHeight) * count;
  }

  moveTo(place: number): void {
    if (this.viewer.scrollMode === viewerLib.ScrollMode.PAGE) this.turnTo(place);
    else this.offset = offsetOf(this.sheets, place);
  }

  /** Mostra o começo do documento, com a folga antes da primeira página. O pdf.js, que não a
   * conhece, leva a página ao alto da área. */
  toStart(): void {
    this.offset = this.start;
    // Em fila horizontal, a folga também é a de cima.
    if (this.sideways) this.container.scrollTop = 0;
  }

  /** Faz `change`, que muda o zoom ou o tamanho da área; quem estava no começo continua nele. */
  keepStart(change: () => void): void {
    const atStart = this.atStart;
    change();
    if (atStart) this.toStart();
  }

  private get atStart(): boolean {
    const { viewer } = this;
    if (viewer.scrollMode === viewerLib.ScrollMode.PAGE && this.shownPages.first > 0) return false;
    return this.offset <= this.start + 1;
  }

  private get start(): number {
    const { clientHeight, clientWidth } = this.container;
    return startOf(this.sheets, this.sideways ? clientWidth : clientHeight);
  }

  /** De uma página por vez: a página de `place` e, se ela não cabe inteira, a altura nela. */
  private turnTo(place: number): void {
    const { container, viewer } = this;
    const fits = container.scrollHeight - container.clientHeight <= 1;
    const nearest = fits ? Math.round(place) : Math.floor(place + NEARLY);
    const index = Math.min(Math.max(nearest, 0), viewer.pagesCount - 1);
    const before = this.shownPages;
    if (index < before.first || index >= before.first + before.count) {
      viewer.currentPageNumber = index + 1;
    }
    const { first, count } = this.shownPages;
    this.offset = ((place - first) / count) * container.scrollHeight;
  }

  /** As páginas que estão na tela, de uma por vez: a atual, ou a dupla dela. */
  private get shownPages(): { first: number; count: number } {
    const pages = this.container.querySelectorAll<HTMLElement>(".page");
    return { first: Number(pages[0]?.dataset.pageNumber ?? 1) - 1, count: pages.length || 1 };
  }

  private get sideways(): boolean {
    return this.viewer.scrollMode === viewerLib.ScrollMode.HORIZONTAL;
  }

  private get offset(): number {
    return this.sideways ? this.container.scrollLeft : this.container.scrollTop;
  }

  private set offset(value: number) {
    const { container, sideways } = this;
    const limit = sideways
      ? container.scrollWidth - container.clientWidth
      : container.scrollHeight - container.clientHeight;
    const next = Math.min(Math.max(value, 0), limit);
    // O navegador arredonda a rolagem: menos que um pixel não a tira do lugar.
    if (Math.abs(next - this.offset) < 1) return;
    if (sideways) container.scrollLeft = next;
    else container.scrollTop = next;
  }

  private get sheets(): Sheets {
    const { container, sideways, viewer } = this;
    const area = container.getBoundingClientRect();
    const origin = sideways
      ? area.left + container.clientLeft - container.scrollLeft
      : area.top + container.clientTop - container.scrollTop;
    return {
      count: viewer.pagesCount,
      span: (index) => {
        const box: DOMRect = viewer.getPageView(index).div.getBoundingClientRect();
        return sideways
          ? { start: box.left - origin, end: box.right - origin }
          : { start: box.top - origin, end: box.bottom - origin };
      },
    };
  }
}
