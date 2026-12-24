// As páginas de uma aba em apresentação: uma por vez, inteira na tela. O modo é do pdf.js, que
// nele também deixa inertes os campos de formulário e o que a página tem de clicável além dos
// links; aqui ele é ligado, e a leitura volta depois como estava.

import type { ViewState } from "./document-view";
import type { Navigation } from "./navigation";
import { type EventBus, type PDFViewer, viewerLib } from "./pdfjs";

type ReadingModes = Pick<ViewState, "scaleValue" | "scrollMode" | "spreadMode">;

/** Os estados do pdf.js, que não os exporta. */
const NORMAL = 1;
const FULLSCREEN = 3;

export class PresentedPages {
  private before: (ReadingModes & { place: Navigation["place"] }) | null = null;

  constructor(
    private readonly viewer: PDFViewer,
    private readonly eventBus: EventBus,
    private readonly navigation: Navigation,
    private readonly state: ReadingModes,
    private readonly setScale: (value: string) => void,
  ) {}

  get on(): boolean {
    return this.before !== null;
  }

  /** Os modos da leitura: os de agora ou, na apresentação, os que voltam depois dela. */
  get readingModes(): ReadingModes {
    return this.before ?? this.state;
  }

  set(on: boolean): void {
    const { before, navigation, viewer } = this;
    if (on === this.on) return;
    const page = viewer.currentPageNumber;
    if (before) {
      this.before = null;
      this.enter(NORMAL);
      this.apply(before);
      // Quem não saiu da página volta à altura dela em que lia.
      if (before.place?.page === page) navigation.show(before.place);
      else viewer.currentPageNumber = page;
      return;
    }
    const { scaleValue, scrollMode, spreadMode } = this.state;
    this.before = { scaleValue, scrollMode, spreadMode, place: navigation.place };
    this.enter(FULLSCREEN);
    this.apply({
      scaleValue: "page-fit",
      scrollMode: viewerLib.ScrollMode.PAGE,
      spreadMode: viewerLib.SpreadMode.NONE,
    });
    // Quem já lia uma página por vez não trocou de modo, e a folha se refaz mesmo assim.
    viewer.currentPageNumber = page;
  }

  private enter(state: number): void {
    this.viewer.presentationModeState = state;
    this.eventBus.dispatch("presentationmodechanged", { source: this, state });
  }

  private apply({ scaleValue, scrollMode, spreadMode }: ReadingModes): void {
    this.viewer.scrollMode = scrollMode;
    this.viewer.spreadMode = spreadMode;
    this.setScale(scaleValue);
  }
}
