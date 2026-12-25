// A mão: arrastar a página com o mouse para rolar, em vez de selecionar o texto dela. É uma das
// ferramentas da barra e, com o espaço apertado, vale por cima de qualquer outra (`space-hand.ts`).

/** Nestes o arrasto não começa: quem clica num link ou num campo quer o link e o campo. */
const CONTROLS = "a[href], button, input, select, textarea, [role=button], [contenteditable=true]";

export class HandTool {
  private on = false;
  /** Vale enquanto a tecla está apertada; `dragged` diz se ela já serviu para arrastar. */
  private held = false;
  private dragged = false;

  constructor(
    private readonly container: HTMLElement,
    signal: AbortSignal,
  ) {
    this.listen("pointerdown", (event) => this.grab(event), signal);
    // Sem isto o arrasto selecionaria o texto por onde passa.
    const hold = (event: MouseEvent): void => {
      event.preventDefault();
      container.focus({ preventScroll: true });
    };
    this.listen("mousedown", hold, signal);
  }

  set(on: boolean): void {
    this.on = on;
    this.container.classList.toggle("hand", on);
  }

  /** Vale até `release`, seja qual for a ferramenta em uso. */
  hold(): void {
    this.held = true;
    this.dragged = false;
    this.container.classList.add("held");
  }

  /** Devolve se a mão chegou a arrastar a página. O arrasto em curso vai até soltarem o botão. */
  release(): boolean {
    this.held = false;
    this.container.classList.remove("held");
    return this.dragged;
  }

  private listen<K extends "mousedown" | "pointerdown">(
    type: K,
    take: (event: HTMLElementEventMap[K]) => void,
    signal: AbortSignal,
  ): void {
    this.container.addEventListener(
      type,
      (event) => {
        if (this.on && startsDrag(event)) take(event);
      },
      { signal },
    );
    // Na captura, para a ferramenta que está por baixo não saber do gesto.
    this.container.addEventListener(
      type,
      (event) => {
        if (!this.held || !startsDrag(event)) return;
        event.stopImmediatePropagation();
        take(event);
      },
      { capture: true, signal },
    );
  }

  private grab(event: PointerEvent): void {
    // No toque, arrastar já rola.
    if (event.pointerType === "touch") return;
    const { container } = this;
    const { clientX, clientY, pointerId } = event;
    const { scrollLeft, scrollTop } = container;
    const drag = new AbortController();
    const { signal } = drag;
    this.dragged = true;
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

function startsDrag({ button, target }: MouseEvent): boolean {
  return button === 0 && !(target as Element).closest(CONTROLS);
}
