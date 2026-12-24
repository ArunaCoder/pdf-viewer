// Os saltos dentro do documento e a volta deles: liga o histórico da aba ao pdf.js, que avisa
// antes de seguir um link ou um item do sumário.

import { NavigationHistory, type ReadingPosition } from "./navigation-history";
import type { PagePoint } from "./page-point";
import { type EventBus, type PDFLinkService, type PDFViewer, viewerLib } from "./pdfjs";

interface ViewerLocation {
  pageNumber: number;
  left: number;
  top: number;
}

/**
 * O barramento que o `PDFLinkService` recebe: repassa ao da aba o que ele emite e não lhe
 * devolve nada. Ele só escuta para levar o foco ao texto da página de destino, quando ela
 * termina de ser desenhada, e esse foco rola o documento: quem já tivesse voltado seria puxado
 * de novo para lá. Aqui quem leva o foco é a `Navigation`, sem rolar.
 */
export function linkEventBus(target: EventBus): EventBus {
  class LinkEventBus extends viewerLib.EventBus {
    override dispatch(eventName: string, data: object): void {
      target.dispatch(eventName, data);
    }
  }
  return new LinkEventBus();
}

export class Navigation {
  private readonly history = new NavigationHistory();
  private location: ViewerLocation | null = null;
  /** A página de destino de um link, enquanto o texto dela não aparece, e onde estava o foco. */
  private arriving: { page: number; focus: Element | null } | null = null;

  constructor(
    eventBus: EventBus,
    linkService: PDFLinkService,
    private readonly viewer: PDFViewer,
    private readonly changed: () => void,
  ) {
    eventBus.on("updateviewarea", ({ location }: { location: ViewerLocation | null }) => {
      this.location = location;
    });
    eventBus.on("textlayerrendered", ({ pageNumber }: { pageNumber: number }) => {
      if (pageNumber === this.arriving?.page) this.arrive();
    });
    // A forma que o `PDFLinkService` espera de um histórico. O destino do salto não interessa:
    // o ponto a guardar é onde se estiver ao sair de lá.
    linkService.setHistory({
      pushCurrentPosition: () => this.leave(),
      push: ({ pageNumber }: { pageNumber: number }) => {
        this.arriving = { page: pageNumber, focus: document.activeElement };
        this.arrive();
      },
      pushPage: () => undefined,
      back: () => this.back(),
      forward: () => this.forward(),
    });
  }

  get canGoBack(): boolean {
    return this.history.canGoBack;
  }

  get canGoForward(): boolean {
    return this.history.canGoForward;
  }

  /** Toma o lugar de `other`, do mesmo documento: dá para voltar aos pontos dela. */
  continueFrom(other: Navigation): void {
    this.history.continueFrom(other.history);
    this.changed();
  }

  /** Chamado antes de um salto, para dar para voltar ao ponto de leitura atual. */
  leave(): void {
    this.arriving = null;
    const here = this.position();
    if (!here) return;
    this.history.leave(here);
    this.changed();
  }

  /** Salta para um ponto da página, em pontos do PDF, com volta para onde se está. */
  jump(pageNumber: number, { left, top }: { left: number; top: number }): void {
    this.leave();
    this.viewer.scrollPageIntoView({
      pageNumber,
      destArray: [null, { name: "XYZ" }, left, top, null],
      allowNegativeOffset: true,
    });
  }

  back(): void {
    this.travel((here) => this.history.back(here));
  }

  forward(): void {
    this.travel((here) => this.history.forward(here));
  }

  /**
   * O foco acompanha o link, para a leitura pelo teclado seguir da página de destino. O texto
   * dela pode demorar, e quem nesse meio-tempo foi a outro lugar — o campo de página, a busca —
   * não perde o que digita ali.
   */
  private arrive(): void {
    if (!this.arriving) return;
    const { page, focus } = this.arriving;
    const text: HTMLElement | undefined = this.viewer.getPageView(page - 1)?.textLayer?.div;
    if (!text?.isConnected) return;
    this.arriving = null;
    const { activeElement } = document;
    // O link que saiu da tela com a página dele deixa o foco no `body`.
    if (activeElement !== focus && activeElement !== document.body) return;
    text.focus({ preventScroll: true });
  }

  /** Mostra `position` sem guardar o ponto de que se sai; sem `top`, o alto da página. */
  show(position: PagePoint): void {
    this.viewer.scrollPageIntoView({
      // O arquivo pode ter encolhido desde então.
      pageNumber: Math.min(position.page, this.viewer.pagesCount),
      destArray: [null, { name: "XYZ" }, position.left, position.top, null],
      allowNegativeOffset: true,
    });
  }

  /** O ponto de leitura, como o pdf.js o contou da última vez. */
  get place(): Omit<ReadingPosition, "scale"> | null {
    if (!this.location) return null;
    const { pageNumber, left, top } = this.location;
    return { page: pageNumber, left, top };
  }

  private travel(step: (here: ReadingPosition) => ReadingPosition | null): void {
    const here = this.position();
    if (!here) return;
    const target = step(here);
    this.arriving = null;
    if (target) {
      if (target.scale !== here.scale) this.viewer.currentScaleValue = target.scale;
      this.show(target);
    }
    this.changed();
  }

  private position(): ReadingPosition | null {
    // A rolagem só chega ao pdf.js no quadro seguinte; sem isto, dois saltos seguidos leriam
    // o ponto de antes do primeiro.
    this.viewer.update();
    const { place } = this;
    return place && { ...place, scale: String(this.viewer.currentScaleValue) };
  }
}
