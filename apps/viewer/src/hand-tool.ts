// A ferramenta Mão: arrastar a página com o mouse para rolar, em vez de selecionar o texto dela.

/** Nestes o arrasto não começa: quem clica num link ou num campo quer o link e o campo. */
const CONTROLS = "a[href], button, input, select, textarea, [role=button], [contenteditable=true]";

export class HandTool {
  private on = false;

  constructor(
    private readonly container: HTMLElement,
    signal: AbortSignal,
  ) {
    // No toque, arrastar já rola.
    container.addEventListener("pointerdown", (event) => this.grab(event), { signal });
    // Sem isto o arrasto selecionaria o texto por onde passa.
    container.addEventListener(
      "mousedown",
      (event) => {
        if (!this.takes(event)) return;
        event.preventDefault();
        container.focus({ preventScroll: true });
      },
      { signal },
    );
  }

  set(on: boolean): void {
    this.on = on;
    this.container.classList.toggle("hand", on);
  }

  private takes({ button, target }: MouseEvent): boolean {
    return this.on && button === 0 && !(target as Element).closest(CONTROLS);
  }

  private grab(event: PointerEvent): void {
    if (event.pointerType === "touch" || !this.takes(event)) return;
    const { container } = this;
    const { clientX, clientY, pointerId } = event;
    const { scrollLeft, scrollTop } = container;
    const drag = new AbortController();
    const { signal } = drag;
    container.setPointerCapture(pointerId);
    container.classList.add("grabbing");
    container.addEventListener(
      "pointermove",
      (move) => {
        container.scrollLeft = scrollLeft + clientX - move.clientX;
        container.scrollTop = scrollTop + clientY - move.clientY;
      },
      { signal },
    );
    // Chega também quando o botão é solto fora da janela ou o sistema toma o ponteiro.
    container.addEventListener(
      "lostpointercapture",
      () => {
        drag.abort();
        container.classList.remove("grabbing");
      },
      { signal },
    );
  }
}
