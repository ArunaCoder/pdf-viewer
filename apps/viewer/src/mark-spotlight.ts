// Leva a leitura até uma anotação e a mostra por um instante com uma moldura: numa página
// cheia, chegar perto não diz qual é.

import { normalized } from "./annotation-boxes";
import type { Mark } from "./comment-list";
import { el } from "./dom";
import type { Navigation } from "./navigation";
import type { PDFViewer } from "./pdfjs";

/** Quanto a moldura fica. */
const SHOWN_MS = 2500;
/** A folga, em pixels, entre a anotação e a borda da área de leitura. */
const MARGIN = 24;

export class MarkSpotlight {
  private readonly frame = el("div", { class: "mark-spotlight", attrs: { "aria-hidden": "true" } });
  private timer = 0;

  constructor(
    private readonly viewer: PDFViewer,
    private readonly navigation: Navigation,
    private readonly container: HTMLElement,
  ) {}

  show({ page, rect }: Mark): void {
    const view = this.viewer.getPageView(page - 1);
    if (!view) return;
    const { viewport } = view;
    const [left, top, right, bottom] = normalized([
      ...pointOf(viewport.convertToViewportPoint(rect[0], rect[1])),
      ...pointOf(viewport.convertToViewportPoint(rect[2], rect[3])),
    ]);
    if (!this.isVisible(view.div, [left, top, right, bottom])) {
      const { clientWidth, clientHeight } = this.container;
      // A quarta parte de cima fica livre: o que vem antes da anotação explica o que ela diz.
      const y = top - clientHeight / 4;
      // Se dá para ver desde a margem da página, a linha começa inteira na tela.
      const x = right + MARGIN <= clientWidth ? 0 : left - MARGIN;
      const [pdfLeft, pdfTop] = viewport.convertToPdfPoint(x, y);
      this.navigation.jump(page, { left: pdfLeft, top: pdfTop });
    }
    const { width, height } = viewport;
    const { style } = this.frame;
    style.left = percent(left / width);
    style.top = percent(top / height);
    style.width = percent((right - left) / width);
    style.height = percent((bottom - top) / height);
    view.div.append(this.frame);
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.frame.remove(), SHOWN_MS);
  }

  destroy(): void {
    window.clearTimeout(this.timer);
    this.frame.remove();
  }

  private isVisible(
    page: HTMLElement,
    [left, top, right, bottom]: readonly [number, number, number, number],
  ): boolean {
    if (!page.isConnected) return false;
    const sheet = page.getBoundingClientRect();
    const area = this.container.getBoundingClientRect();
    return (
      sheet.top + top >= area.top &&
      sheet.top + bottom <= area.top + this.container.clientHeight &&
      sheet.left + left >= area.left &&
      sheet.left + right <= area.left + this.container.clientWidth
    );
  }
}

/** O pdf.js declara o ponto como `any[]`. */
function pointOf([x, y]: number[]): [number, number] {
  return [x ?? 0, y ?? 0];
}

function percent(part: number): string {
  return `${part * 100}%`;
}
