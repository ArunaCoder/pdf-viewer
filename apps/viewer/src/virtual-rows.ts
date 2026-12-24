// Uma lista comprida em que só existem no DOM as linhas à vista, todas da mesma altura.

export interface Scroller {
  /** Quanto a lista está rolada, em pixels. */
  readonly scrollTop: number;
  /** A altura visível. */
  readonly height: number;
}

export interface RowWindow {
  /** A primeira linha à vista e a seguinte à última. */
  readonly first: number;
  readonly end: number;
  /** Onde, no conteúdo, fica o alto da linha `index`. */
  readonly topOf: (index: number) => number;
}

/** Acima disto o Chromium não rola: uma lista maior desliza mais de um pixel por pixel rolado. */
const MAX_HEIGHT = 16_000_000;

/** A altura do conteúdo de uma lista de `count` linhas, para a barra de rolagem. */
export function contentHeight(count: number, rowHeight: number): number {
  return Math.min(count * rowHeight, MAX_HEIGHT);
}

/** As linhas à vista numa lista de `count` linhas de `rowHeight` pixels. */
export function rowWindow(
  count: number,
  rowHeight: number,
  { scrollTop, height }: Scroller,
): RowWindow {
  const offset = scrollTop * scale(count, rowHeight, height);
  return {
    first: Math.min(count, Math.max(0, Math.floor(offset / rowHeight))),
    end: Math.min(count, Math.ceil((offset + height) / rowHeight)),
    topOf: (index) => index * rowHeight - offset + scrollTop,
  };
}

/**
 * Quanto rolar para a linha `index` ficar à vista; a que já está não move a lista, e a que
 * estava longe vem para o meio.
 */
export function scrollToRow(
  index: number,
  count: number,
  rowHeight: number,
  { scrollTop, height }: Scroller,
): number {
  const ratio = scale(count, rowHeight, height);
  const offset = scrollTop * ratio;
  const top = index * rowHeight;
  const bottom = top + rowHeight;
  if (top >= offset && bottom <= offset + height) return scrollTop;
  const above = offset - top;
  const below = bottom - (offset + height);
  const near = Math.max(above, below) <= rowHeight;
  const target = !near ? top - (height - rowHeight) / 2 : above > 0 ? top : bottom - height;
  const last = Math.max(0, contentHeight(count, rowHeight) - height);
  return Math.min(Math.max(0, target / ratio), last);
}

/** Quantos pixels da lista passam a cada pixel rolado. */
function scale(count: number, rowHeight: number, height: number): number {
  const full = count * rowHeight;
  const content = contentHeight(count, rowHeight);
  return full > content ? (full - height) / (content - height) : 1;
}
