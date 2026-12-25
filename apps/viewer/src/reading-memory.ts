// A volta ao ponto em que a leitura de um documento parou, e a conta que se dá dele ao Rust a
// cada pausa: é ele quem guarda isso para a próxima vez, se a pessoa quiser.

import { type DocumentInfo, type ReadingView, rememberView } from "./ipc";
import type { Navigation } from "./navigation";
import type { PagePoint } from "./page-point";
import type { PDFViewer } from "./pdfjs";

/** Quanto a leitura fica parada antes de ser guardada, em ms. */
const PAUSE_MS = 500;

export class ReadingMemory {
  private readonly documentId: number;
  /** O ponto em que começar, enquanto o documento não assenta nele. */
  private target: PagePoint | null;
  /** A leitura a que o ponto pertence; `null` se foi o documento que o pediu. */
  private reading: ReadingView | null;
  /** Se o pdf.js já sabe o tamanho de todas as páginas. */
  private measured = false;
  private readonly settling = new AbortController();
  private timer = 0;
  private known = "";

  /** `current` é como a aba está; `null` enquanto ainda não mostra o documento. */
  constructor(
    { id, view }: DocumentInfo,
    private readonly viewer: PDFViewer,
    private readonly navigation: Navigation,
    private readonly current: () => ReadingView | null,
  ) {
    this.documentId = id;
    this.target = view;
    this.reading = view;
  }

  /** Começa no alto da página `page`: sem leitura guardada, vale a que o documento pede. */
  startAt(page: number): void {
    this.target ??= { page, left: null, top: null };
  }

  /**
   * Vai ao ponto em que a leitura parou. É chamado quando o documento ganha as páginas e
   * quando a aba aparece: oculta, ela não tem o que rolar.
   */
  resume(): void {
    const { target, viewer } = this;
    if (!target || viewer.pagesCount === 0 || viewer.container.clientWidth === 0) return;
    this.navigation.show(target);
    if (this.measured) this.settle();
    else this.waitForPages();
  }

  /**
   * Antes de ler todas as páginas, o pdf.js as supõe do tamanho da primeira, e o ponto de
   * leitura anda quando não são. No fim volta-se a ele, a menos que a pessoa já tenha feito
   * alguma coisa.
   */
  private waitForPages(): void {
    const { signal } = this.settling;
    for (const type of ["pointerdown", "keydown", "wheel"]) {
      window.addEventListener(type, () => this.settle(), { capture: true, passive: true, signal });
    }
    this.viewer.pagesPromise?.then(
      () => {
        this.measured = true;
        this.resume();
      },
      // A página que não se lê já é dita por quem mostra o documento.
      () => undefined,
    );
  }

  private settle(): void {
    this.settling.abort();
    this.target = null;
    this.changed();
  }

  /** O documento ainda vai ao ponto em que a leitura parou. */
  get arriving(): boolean {
    return this.target !== null;
  }

  /** Algo na aba mudou. */
  changed(): void {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.save(), PAUSE_MS);
  }

  /** Como a leitura está neste instante; `null` se o documento não apareceu. */
  now(): ReadingView | null {
    // A rolagem só chega ao pdf.js no quadro seguinte.
    this.viewer.update();
    return this.target ? this.reading : this.current();
  }

  /** Retoma a leitura em `view`, assim que o documento estiver à vista. */
  aim(view: ReadingView): void {
    this.target = view;
    this.reading = view;
    this.resume();
  }

  /** Guarda já o que esperava a pausa: a aba está fechando. */
  async flush(): Promise<void> {
    this.viewer.update();
    await this.save();
  }

  destroy(): void {
    window.clearTimeout(this.timer);
    this.settling.abort();
    this.target = null;
  }

  private async save(): Promise<void> {
    window.clearTimeout(this.timer);
    this.timer = 0;
    // Enquanto o documento não assenta, o lugar em que está ainda não é o da pessoa.
    const view = this.target ? null : this.current();
    const text = JSON.stringify(view);
    if (!view || text === this.known) return;
    this.known = text;
    // A falha custa retomar a leitura noutro dia, e não atrapalha a de agora.
    await rememberView(this.documentId, view).catch(() => undefined);
  }
}
