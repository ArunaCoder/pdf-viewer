// Mudar a ordem de uma lista arrastando as linhas pela alça. Quem usa o teclado tem os botões
// de cada linha; aqui é só o ponteiro.

/** `items` com o item de `from` no lugar `to`. */
export function move<T>(items: readonly T[], from: number, to: number): T[] {
  const rest = items.toSpliced(from, 1);
  return rest.toSpliced(to, 0, ...items.slice(from, from + 1));
}

/** Onde cai a linha arrastada com o ponteiro em `y`: depois das que têm o meio acima dele. */
export function dropIndex(middles: readonly number[], y: number): number {
  return middles.filter((middle) => middle < y).length;
}

export interface ListDrag {
  /** A alça de cada linha. */
  grip: string;
  /** O que rola quando a lista não cabe na tela. */
  scroller: HTMLElement;
  /** A linha de `from` passou a `to`, ainda com o ponteiro apertado. */
  moved: (from: number, to: number) => void;
  /** O arrasto terminou; a linha foi de `from` a `to`. */
  done: (from: number, to: number) => void;
}

/** Deixa arrastar as linhas de `list`, que são os filhos dela. */
export function enableDrag(list: HTMLElement, options: ListDrag): void {
  list.addEventListener("pointerdown", (event) => {
    const grip = (event.target as Element).closest(options.grip);
    const row = [...list.children].find((child) => child.contains(grip));
    if (!row || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    drag(list, row, event.pointerId, options);
  });
}

/** A que distância da borda, em pixels, o ponteiro faz a lista rolar. */
const EDGE = 28;

function drag(list: HTMLElement, row: Element, pointer: number, options: ListDrag): void {
  const position = (): number => [...list.children].indexOf(row);
  const start = position();
  const follow = ({ clientY }: PointerEvent): void => {
    scrollNearEdge(options.scroller, clientY);
    const middles = [...list.children]
      .filter((other) => other !== row)
      .map((other) => {
        const { top, height } = other.getBoundingClientRect();
        return top + height / 2;
      });
    const from = position();
    const to = dropIndex(middles, clientY);
    if (from >= 0 && from !== to) options.moved(from, to);
  };
  // O Esc desiste do arrasto, e não do diálogo em que a lista está.
  const giveUp = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    const from = position();
    if (from >= 0 && from !== start) options.moved(from, start);
    list.releasePointerCapture(pointer);
  };
  const end = (): void => {
    list.removeEventListener("pointermove", follow);
    window.removeEventListener("keydown", giveUp, true);
    row.classList.remove("dragging");
    options.done(start, position());
  };
  // Na lista, e não na alça: a linha muda de lugar no documento, e perderia o ponteiro.
  list.setPointerCapture(pointer);
  row.classList.add("dragging");
  list.addEventListener("pointermove", follow);
  list.addEventListener("lostpointercapture", end, { once: true });
  window.addEventListener("keydown", giveUp, true);
}

function scrollNearEdge(scroller: HTMLElement, y: number): void {
  const { top, bottom } = scroller.getBoundingClientRect();
  if (y < top + EDGE) scroller.scrollBy(0, -EDGE);
  else if (y > bottom - EDGE) scroller.scrollBy(0, EDGE);
}
