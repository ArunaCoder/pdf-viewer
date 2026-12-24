// Os gestos sobre a página: zoom por pinça e por Ctrl com a roda, presos ao ponto sob o
// cursor, e a roda nos modos em que o navegador não faz o que se espera dela.

import { oncePerFrame } from "./frame";
import { type PDFViewer, pdfjsLib, viewerLib } from "./pdfjs";
import { PageTurner, wheelScroll, zoomFactor } from "./wheel";
import { MAX_SCALE, MIN_SCALE } from "./zoom";

/** Quanto o redesenho nítido espera o gesto acabar, em ms. */
const DRAWING_DELAY = 300;

type Point = readonly [x: number, y: number];

/** Um ponto preso à página: a fração da largura e da altura dela. */
interface Anchor {
  page: Element;
  across: number;
  down: number;
}

export class Gestures {
  private readonly abort = new AbortController();
  private readonly turner = new PageTurner();
  private ctrlPressed = false;
  private factor = 1;
  private point: Point = [0, 0];
  // A pinça manda dezenas de eventos por segundo, e cada zoom refaz o layout do documento.
  private readonly zoomSoon = oncePerFrame(() => this.zoom());

  constructor(
    private readonly container: HTMLElement,
    private readonly viewer: PDFViewer,
  ) {
    const { signal } = this.abort;
    container.addEventListener("wheel", (event) => this.onWheel(event), { passive: false, signal });
    const track = (event: KeyboardEvent): void => {
      this.ctrlPressed = event.ctrlKey;
    };
    window.addEventListener("keydown", track, { capture: true, signal });
    window.addEventListener("keyup", track, { capture: true, signal });
    window.addEventListener(
      "blur",
      () => {
        this.ctrlPressed = false;
      },
      { signal },
    );
    new pdfjsLib.TouchManager({
      container,
      onPinching: ([x, y]: Point, before: number, now: number) =>
        this.scaleBy(now / before, [x, y]),
      signal,
    });
  }

  destroy(): void {
    this.abort.abort();
  }

  private onWheel(event: WheelEvent): void {
    if (event.ctrlKey) {
      event.preventDefault();
      this.scaleBy(zoomFactor(event, this.ctrlPressed), [event.clientX, event.clientY]);
      return;
    }
    const { ScrollMode } = viewerLib;
    const move = wheelScroll(event, this.viewer.scrollMode === ScrollMode.HORIZONTAL);
    if (move) {
      event.preventDefault();
      this.container.scrollBy(move);
    } else if (this.viewer.scrollMode === ScrollMode.PAGE && event.deltaY !== 0) {
      this.turnPage(event);
    }
  }

  private turnPage(event: WheelEvent): void {
    const { container, viewer } = this;
    const { scrollTop, scrollHeight, clientHeight } = container;
    const atEdge = event.deltaY > 0 ? scrollTop + clientHeight >= scrollHeight - 1 : scrollTop <= 0;
    const turn = this.turner.turn(event, atEdge, event.timeStamp);
    if (atEdge) event.preventDefault();
    if (turn > 0) viewer.nextPage();
    // Quem lê para trás chega à página anterior pelo fim dela.
    else if (turn < 0 && viewer.previousPage()) container.scrollTop = container.scrollHeight;
  }

  private scaleBy(factor: number, point: Point): void {
    this.factor *= factor;
    this.point = point;
    if (factor !== 1) this.zoomSoon();
  }

  private zoom(): void {
    const scale = this.viewer.currentScale;
    const wanted = Math.min(Math.max(scale * this.factor, MIN_SCALE), MAX_SCALE);
    const next = Math.round(wanted * 100) / 100;
    // O resto do arredondamento fica para o próximo passo: numa pinça lenta, nenhum evento
    // sozinho chegaria a 1%.
    this.factor = wanted / next;
    if (next !== scale) this.rescale(next, this.point);
  }

  /** Amplia até `area`, um retângulo da janela, ocupar a vista, com ela no meio. */
  zoomTo(area: DOMRect): void {
    const { container, viewer } = this;
    const view = container.getBoundingClientRect();
    const { clientWidth: width, clientHeight: height } = container;
    const factor = Math.min(width / area.width, height / area.height);
    // Para baixo: a área marcada cabe inteira.
    const wanted = Math.floor(viewer.currentScale * factor * 100) / 100;
    this.rescale(
      Math.min(Math.max(wanted, MIN_SCALE), MAX_SCALE),
      [area.left + area.width / 2, area.top + area.height / 2],
      [view.left + width / 2, view.top + height / 2],
    );
  }

  /** Muda a escala, com o ponto `from` da página indo parar em `to`. */
  private rescale(scale: number, from: Point, to: Point = from): void {
    const anchor = this.anchorAt(from);
    const area = this.container.getBoundingClientRect();
    this.viewer.updateScale({
      scaleFactor: scale / this.viewer.currentScale,
      drawingDelay: DRAWING_DELAY,
      origin: [from[0] - area.left, from[1] - area.top],
    });
    if (anchor) this.keep(anchor, to);
  }

  private anchorAt([x, y]: Point): Anchor | null {
    const under = document.elementFromPoint(x, y)?.closest(".page");
    const page: Element | null | undefined =
      under && this.container.contains(under)
        ? under
        : this.viewer.getPageView(this.viewer.currentPageNumber - 1)?.div;
    if (!page) return null;
    const box = page.getBoundingClientRect();
    return { page, across: (x - box.left) / box.width, down: (y - box.top) / box.height };
  }

  /**
   * Devolve o ponto da página ao lugar em que estava. O pdf.js já rola até perto; a sobra são
   * as margens entre as páginas, que não crescem com o zoom.
   */
  private keep({ page, across, down }: Anchor, [x, y]: Point): void {
    const box = page.getBoundingClientRect();
    this.container.scrollBy(box.left + across * box.width - x, box.top + down * box.height - y);
  }
}
