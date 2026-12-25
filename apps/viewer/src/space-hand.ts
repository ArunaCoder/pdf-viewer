// O espaço faz duas coisas: o toque desce uma tela, e a tecla segurada vira a mão. Qual das duas
// foi só se sabe quando ela é solta, e é aí que o toque rola.

/** Acima disto, em ms, a pessoa segurou a tecla, e não tocou nela. */
const TAP_MS = 500;

export interface HeldPage {
  holdHand(): void;
  /** Devolve se a mão chegou a arrastar a página. */
  releaseHand(): boolean;
}

export class SpaceHand<Page extends HeldPage> {
  private held: { page: Page; since: number } | null = null;

  constructor(private readonly tapped: (page: Page) => void) {
    window.addEventListener("keyup", ({ key }) => {
      if (key === " ") this.release(true);
    });
    // Com outra janela à frente, a tecla se solta sem o app saber.
    window.addEventListener("blur", () => this.release(false));
  }

  /** A tecla desceu, ou se repete porque continua apertada. */
  press(page: Page): void {
    if (this.held) return;
    this.held = { page, since: performance.now() };
    page.holdHand();
  }

  private release(byKey: boolean): void {
    const { held } = this;
    if (!held) return;
    this.held = null;
    const dragged = held.page.releaseHand();
    if (byKey && !dragged && performance.now() - held.since < TAP_MS) this.tapped(held.page);
  }
}
