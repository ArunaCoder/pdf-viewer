// Arrastar uma aba para outro lugar da faixa. Enquanto ela anda, as outras só abrem espaço na
// tela; a ordem de verdade muda quando ela é solta.

/** Quanto o ponteiro anda antes de o clique virar arrasto. */
const THRESHOLD = 6;
/** Perto assim da borda, a faixa rola sozinha. */
const EDGE = 28;
/** Quanto ela rola por quadro. */
const EDGE_STEP = 8;

interface Box {
  left: number;
  width: number;
}

/** A posição em que a aba `from`, deslocada `offset` pixels, cai: ela passa a vizinha quando
 * cobre metade dela. */
export function dropIndex(boxes: readonly Box[], from: number, offset: number): number {
  const own = boxes[from];
  if (!own) return from;
  const left = own.left + offset;
  const right = left + own.width;
  const middle = (box: Box): number => box.left + box.width / 2;
  if (offset > 0) return boxes.findLastIndex((box, at) => at <= from || right > middle(box));
  return boxes.findIndex((box, at) => at >= from || left < middle(box));
}

/** As abas como estavam quando o arrasto começou, e onde a arrastada cairia agora. */
interface Layout {
  readonly tabs: readonly HTMLElement[];
  readonly boxes: readonly Box[];
  readonly from: number;
  to: number;
}

/** O botão apertado sobre uma aba, até ser solto. */
interface Gesture {
  readonly tab: HTMLElement;
  readonly startX: number;
  readonly startScroll: number;
  /** Tira os ouvintes do gesto. */
  readonly listening: AbortController;
  x: number;
  /** `null` enquanto ainda pode ser um clique. */
  layout: Layout | null;
}

export class TabDrag {
  private gesture: Gesture | null = null;
  /** O gesto que terminou foi um arrasto, e o clique que vem com o soltar não é um clique. */
  private dragged = false;

  /** `drop` recebe a aba e a posição em que ela foi solta. */
  constructor(
    private readonly strip: HTMLElement,
    private readonly drop: (tab: HTMLElement, index: number) => void,
  ) {
    strip.addEventListener("pointerdown", (event) => this.press(event));
    strip.addEventListener(
      "click",
      (event) => {
        if (this.dragged) event.stopPropagation();
        this.dragged = false;
      },
      true,
    );
  }

  /** O botão do mouse está apertado sobre uma aba. */
  get held(): boolean {
    return this.gesture !== null;
  }

  /** Desiste do arrasto: tudo volta para onde estava. */
  cancel(): void {
    const { gesture, strip } = this;
    this.gesture = null;
    gesture?.listening.abort();
    if (!gesture?.layout) return;
    strip.classList.remove("reordering");
    gesture.tab.classList.remove("dragging");
    for (const tab of gesture.layout.tabs) tab.style.translate = "";
  }

  private press(event: PointerEvent): void {
    this.dragged = false;
    this.cancel();
    const target = event.target as Element;
    const tab = target.closest<HTMLElement>(".tab");
    // O dedo rola a faixa.
    if (!tab || event.button !== 0 || event.pointerType === "touch") return;
    if (target.closest(".tab-close")) return;
    const listening = new AbortController();
    const { signal } = listening;
    this.gesture = {
      tab,
      startX: event.clientX,
      startScroll: this.strip.scrollLeft,
      listening,
      x: event.clientX,
      layout: null,
    };
    window.addEventListener("pointermove", (move) => this.move(move), { signal });
    window.addEventListener("pointerup", () => this.release(), { signal });
    window.addEventListener("pointercancel", () => this.cancel(), { signal });
    window.addEventListener("blur", () => this.cancel(), { signal });
    window.addEventListener(
      "keydown",
      (key) => {
        if (key.key !== "Escape" || !this.dragged) return;
        key.preventDefault();
        key.stopPropagation();
        this.cancel();
      },
      { signal, capture: true },
    );
  }

  private move(event: PointerEvent): void {
    const { gesture } = this;
    if (!gesture) return;
    gesture.x = event.clientX;
    if (!gesture.layout) {
      if (Math.abs(gesture.x - gesture.startX) < THRESHOLD) return;
      gesture.layout = this.begin(gesture.tab, event.pointerId);
      this.scrollAtEdge(gesture);
    }
    this.follow(gesture);
  }

  private begin(tab: HTMLElement, pointerId: number): Layout {
    const { strip } = this;
    this.dragged = true;
    strip.classList.add("reordering");
    tab.classList.add("dragging");
    // Fora da faixa e da janela, o ponteiro continua sendo dela.
    strip.setPointerCapture(pointerId);
    const tabs = [...strip.querySelectorAll<HTMLElement>(".tab")];
    const from = tabs.indexOf(tab);
    const boxes = tabs.map(({ offsetLeft, offsetWidth }) => ({
      left: offsetLeft,
      width: offsetWidth,
    }));
    return { tabs, boxes, from, to: from };
  }

  /** Põe as abas onde ficariam se a arrastada fosse solta agora. */
  private follow({ tab, x, startX, startScroll, layout }: Gesture): void {
    if (!layout) return;
    const { tabs, boxes, from } = layout;
    const [own, first, last] = [boxes[from], boxes[0], boxes.at(-1)];
    if (!own || !first || !last) return;
    const travelled = x - startX + this.strip.scrollLeft - startScroll;
    const furthest = last.left + last.width - own.left - own.width;
    const offset = Math.min(Math.max(travelled, first.left - own.left), furthest);
    const to = dropIndex(boxes, from, offset);
    layout.to = to;
    const room = own.width + (Number.parseFloat(getComputedStyle(this.strip).columnGap) || 0);
    tabs.forEach((other, index) => {
      const makesRoomBefore = index > from && index <= to;
      const makesRoomAfter = index < from && index >= to;
      const shift = makesRoomBefore ? -room : makesRoomAfter ? room : 0;
      other.style.translate = `${other === tab ? offset : shift}px`;
    });
  }

  /** Com a aba levada até a borda, a faixa segue rolando mesmo com o ponteiro parado. */
  private scrollAtEdge(gesture: Gesture): void {
    if (this.gesture !== gesture) return;
    const { strip } = this;
    const { left, right } = strip.getBoundingClientRect();
    const before = strip.scrollLeft;
    if (gesture.x < left + EDGE) strip.scrollLeft -= EDGE_STEP;
    else if (gesture.x > right - EDGE) strip.scrollLeft += EDGE_STEP;
    if (strip.scrollLeft !== before) this.follow(gesture);
    requestAnimationFrame(() => this.scrollAtEdge(gesture));
  }

  private release(): void {
    const { gesture } = this;
    this.cancel();
    if (!gesture?.layout) return;
    const { from, to } = gesture.layout;
    if (to !== from) this.drop(gesture.tab, to);
  }
}
