// A faixa de abas que não cabe na janela: a roda a rola, a borda esmaecida diz para que lado há
// mais, a aba ativa continua à vista quando o espaço muda e um botão lista todas.

import { button } from "./ui";
import { wheelScroll } from "./wheel";

/** Folga, em pixels, para a rolagem fracionada das telas com escala. */
const SLACK = 1;

export class TabScroller {
  /** Mostra a lista de todas as abas; só existe na tela quando alguma ficou de fora. */
  readonly listButton: HTMLButtonElement;

  /** `active` é a aba que não pode sair da vista; `list` mostra todas a partir do botão. */
  constructor(
    private readonly strip: HTMLElement,
    private readonly active: () => HTMLElement | undefined,
    list: (anchor: HTMLElement) => void,
  ) {
    this.listButton = button({
      icon: "list",
      title: "Todas as abas",
      class: "tab-list",
      attrs: { "aria-haspopup": "menu", "aria-expanded": "false" },
      onClick: () => list(this.listButton),
    });
    this.listButton.hidden = true;
    strip.addEventListener("wheel", (event) => this.onWheel(event), { passive: false });
    strip.addEventListener("scroll", () => this.measure(), { passive: true });
    new ResizeObserver(() => {
      this.reveal(this.active());
      this.measure();
    }).observe(strip);
  }

  reveal(tab: HTMLElement | undefined): void {
    tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  /** Confere o que ficou fora da vista. Chamado também quando as abas mudam. */
  measure(): void {
    const { strip, listButton } = this;
    const { scrollLeft, clientWidth, scrollWidth } = strip;
    // Sem o botão, o lugar dele seria das abas: ele só sai se elas couberem com esse lugar.
    const spare = listButton.hidden ? 0 : listButton.offsetWidth;
    const crowded = scrollWidth > clientWidth + spare + SLACK;
    listButton.hidden = !crowded;
    strip.classList.toggle("crowded", crowded);
    strip.classList.toggle("more-before", scrollLeft > SLACK);
    strip.classList.toggle("more-after", scrollLeft + clientWidth < scrollWidth - SLACK);
  }

  private onWheel(event: WheelEvent): void {
    if (event.ctrlKey) return;
    const { deltaX, deltaY, deltaMode } = event;
    const move = wheelScroll({ deltaX, deltaY, deltaMode, shiftKey: false }, true);
    if (!move) return;
    event.preventDefault();
    this.strip.scrollBy({ left: move.left });
  }
}
