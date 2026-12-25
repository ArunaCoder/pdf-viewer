// O zoom que acompanha a área do documento: "largura", "página inteira" e "automático" são
// refeitos quando a janela, a barra lateral ou a gaveta mudam o espaço, e quando a aba volta a
// aparecer. O pdf.js só mede quando mandam, e numa aba oculta mede zero.

import { type PDFViewer, viewerLib } from "./pdfjs";
import type { ScrollPlace } from "./scroll-place";

/** De quanto em quanto tempo o ajuste acompanha uma mudança em curso, em ms. */
const REFIT_INTERVAL = 100;

/** O que o pdf.js deixa livre dos lados da página ajustada à largura, em pixels. */
const SIDE_SPACE = 40;

/** Se o zoom é um ajuste à área, e não uma porcentagem. */
export function isFit(scaleValue: string): boolean {
  return Number.isNaN(Number.parseFloat(scaleValue)) && scaleValue !== "page-actual";
}

export class ViewportFit {
  private readonly observer: ResizeObserver;
  private timer = 0;
  private hidden = true;
  private changing = false;
  /** O tamanho da área a que o documento já se acomodou. */
  private height = 0;
  private width = 0;

  /**
   * `scaleValue` é o zoom escolhido na aba, aplicado ou à espera de ela aparecer. `busy` diz se
   * redesenhar as páginas agora atrapalha a pessoa: o ajuste espera.
   */
  constructor(
    private readonly container: HTMLElement,
    private readonly viewer: PDFViewer,
    private readonly scroll: ScrollPlace,
    private readonly scaleValue: () => string,
    private readonly busy: () => boolean,
    /** A aba apareceu, já com o zoom certo, ou saiu da tela. */
    private readonly turned: (visible: boolean) => void,
    /** A área mudou de tamanho, e o zoom já acompanhou. */
    private readonly refitted: () => void,
  ) {
    this.observer = new ResizeObserver(([entry]) => {
      this.resized((entry?.borderBoxSize[0]?.inlineSize ?? 0) > 0);
    });
    // Pela borda, e não pelo conteúdo: o zoom faz a barra de rolagem aparecer e sumir, e um
    // ajuste disparado por ela mesma poderia não parar mais.
    this.observer.observe(container, { box: "border-box" });
  }

  /** Aplica o zoom escolhido; com a aba oculta, espera ela aparecer. */
  apply(): void {
    if (this.container.clientWidth === 0 || this.viewer.pagesCount === 0) return;
    const value = this.scaleValue();
    this.scroll.keepStart(() => {
      this.viewer.currentScaleValue = value;
    });
    if (isFit(value)) this.center();
  }

  /**
   * A área mudou de tamanho, e o documento ainda se acomoda nela: o que ele rola agora não é a
   * pessoa rolando. O tamanho se confere aqui porque a rolagem que o navegador encurta, na área
   * que cresceu, é avisada antes de o `ResizeObserver` rodar.
   */
  get adjusting(): boolean {
    const { offsetHeight, offsetWidth } = this.container;
    return this.changing || offsetHeight !== this.height || offsetWidth !== this.width;
  }

  /** Se a página já vai de um lado ao outro da área, seja qual for o zoom que a deixou assim. */
  get fillsWidth(): boolean {
    const { spreadMode, currentPageNumber } = this.viewer;
    const page = this.viewer.getPageView(currentPageNumber - 1);
    if (!page) return false;
    const sheets = spreadMode === viewerLib.SpreadMode.NONE ? 1 : 2;
    return Math.abs(page.width * sheets - (this.container.clientWidth - SIDE_SPACE)) < 2;
  }

  private resized(visible: boolean): void {
    if (!visible) {
      this.hidden = true;
      this.turned(false);
      return;
    }
    if (this.hidden) {
      // No mesmo quadro em que a aba aparece, para ela não surgir com o zoom errado.
      this.hidden = false;
      this.refit();
      this.turned(true);
      return;
    }
    this.refitSoon();
  }

  private refitSoon(): void {
    this.changing = true;
    this.timer ||= window.setTimeout(() => {
      this.timer = 0;
      this.refit();
    }, REFIT_INTERVAL);
  }

  private refit(): void {
    if (this.container.clientWidth === 0 || this.viewer.pagesCount === 0) {
      this.settle();
      return;
    }
    if (this.busy()) {
      this.refitSoon();
      return;
    }
    this.changing = true;
    const value = this.scaleValue();
    if (isFit(value) || this.viewer.currentScaleValue !== value) this.apply();
    // Com zoom fixo nada muda de tamanho, mas podem ter entrado páginas na área visível.
    this.viewer.update();
    this.settle();
    this.refitted();
  }

  private settle(): void {
    this.changing = false;
    this.height = this.container.offsetHeight;
    this.width = this.container.offsetWidth;
  }

  /** Num documento de larguras variadas, a página ajustada fica no meio da área. */
  private center(): void {
    const { scrollMode, currentPageNumber } = this.viewer;
    if (scrollMode === viewerLib.ScrollMode.HORIZONTAL) return;
    const page: HTMLElement | undefined = this.viewer.getPageView(currentPageNumber - 1)?.div;
    const box = page?.closest(".spread") ?? page;
    if (!box) return;
    const target = box.getBoundingClientRect();
    if (target.width > this.container.clientWidth) return;
    const area = this.container.getBoundingClientRect();
    const middle = area.left + this.container.clientLeft + this.container.clientWidth / 2;
    this.container.scrollLeft += target.left + target.width / 2 - middle;
  }

  destroy(): void {
    this.observer.disconnect();
    window.clearTimeout(this.timer);
  }
}
