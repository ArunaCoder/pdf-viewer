// As teclas de leitura — PageDown, espaço, setas — valem com o foco em qualquer lugar da
// janela que não as use para si, e no fim da página viram a folha nos modos em que rolar
// não a vira.

import type { CommandId } from "./commands";
import { followKeyScroll, scrollByKey } from "./key-scroll";
import { isTypingTarget } from "./typing-target";

export type ScrollGesture = Extract<
  CommandId,
  "pageDown" | "pageUp" | "scrollDown" | "scrollUp" | "scrollLeft" | "scrollRight"
>;

const PRESSABLE = [
  "button",
  "a[href]",
  "summary",
  "input",
  "[role=button]",
  "[role=option]",
  "[role=tab]",
  "[role=treeitem]",
].join(",");

const ARROW_WIDGETS = [
  "input",
  "[role=listbox]",
  "[role=menu]",
  "[role=radiogroup]",
  "[role=tablist]",
  "[role=tree]",
].join(",");

const ARROW_KEYS = /^(ctrl\+)?(home|end|arrow(up|down|left|right))$/;

/** Se a tecla é de quem está com o foco: texto num campo, espaço num botão, seta numa lista. */
export function focusOwnsKey(target: EventTarget | null, combo: string): boolean {
  if (isTypingTarget(target)) return true;
  if (!(target instanceof Element)) return false;
  if (combo === "space" || combo === "shift+space") return target.closest(PRESSABLE) !== null;
  if (ARROW_KEYS.test(combo)) return target.closest(ARROW_WIDGETS) !== null;
  // Letra solta é atalho só para quem está lendo: em qualquer outro lugar ela pode ser
  // comando de voz ou a busca de uma lista pela inicial.
  if (combo.length === 1) {
    return target !== document.body && target.closest(".viewer-container") === null;
  }
  return false;
}

/** O que a rolagem precisa do documento, sem depender de quem o desenha. */
export interface ReadingView {
  readonly root: HTMLElement;
  readonly state: { readonly page: number; readonly scrollMode: number };
  nextPage(): void;
  previousPage(): void;
  focus(): void;
}

/** Os modos de rolagem do pdf.js em que descer não leva à página seguinte. */
export interface TurningModes {
  horizontal: number;
  page: number;
}

/** O passo de uma seta, em pixels: o do navegador. */
const LINE = 40;
/** Quanto uma tela cheia avança: sobra um pouco da anterior, para o olho não se perder. */
const SCREEN = 0.875;

const DIRECTIONS: Record<ScrollGesture, { x: -1 | 0 | 1; y: -1 | 0 | 1; screen: boolean }> = {
  pageDown: { x: 0, y: 1, screen: true },
  pageUp: { x: 0, y: -1, screen: true },
  scrollDown: { x: 0, y: 1, screen: false },
  scrollUp: { x: 0, y: -1, screen: false },
  scrollRight: { x: 1, y: 0, screen: false },
  scrollLeft: { x: -1, y: 0, screen: false },
};

/**
 * Rola o documento, ou vira a página quando a rolagem acabou. Devolve `false` quando o
 * navegador já faz a coisa certa sozinho — o foco está no documento e há o que rolar. Com
 * `released`, a tecla já foi solta sem chegar a ele, e quem rola é o app.
 */
export function scrollDocument(
  view: ReadingView,
  gesture: ScrollGesture,
  modes: TurningModes,
  { released = false } = {},
): boolean {
  const container = view.root.querySelector<HTMLElement>(".viewer-container");
  if (!container) return false;
  const focused = container.contains(document.activeElement);
  if (!hasMore(container, view, gesture, modes)) {
    if (!focused) view.focus();
    if (turnsPage(container, view.state.scrollMode, gesture, modes)) {
      turnPage(container, view, gesture);
    }
    return true;
  }
  const { x, y, screen } = DIRECTIONS[gesture];
  const distance = screen ? container.clientHeight * SCREEN : LINE;
  const by = { x: x * distance, y: y * distance };
  if (focused) {
    if (released) scrollByKey(container, by);
    else followKeyScroll(container, by);
    return released;
  }
  view.focus();
  container.scrollBy({ left: by.x, top: by.y });
  return true;
}

function hasMore(
  container: HTMLElement,
  view: ReadingView,
  gesture: ScrollGesture,
  modes: TurningModes,
): boolean {
  const { x, y } = DIRECTIONS[gesture];
  if (y === 0) return hasMoreAside(container, x);
  // Nesses modos não há folha abaixo da atual: descer termina quando ela termina.
  const { scrollMode } = view.state;
  const single = scrollMode === modes.page || scrollMode === modes.horizontal;
  return hasMoreBelow(container, single ? currentSheet(container, view) : null, y);
}

/** Se a tecla vira a página quando não há mais o que rolar. */
function turnsPage(
  container: HTMLElement,
  scrollMode: number,
  gesture: ScrollGesture,
  modes: TurningModes,
): boolean {
  const { y, screen } = DIRECTIONS[gesture];
  // De lado, só quando a página cabe na largura: com sobra, a seta é de quem lê a sobra.
  if (y === 0) return container.scrollWidth <= container.clientWidth + 1;
  return scrollMode === modes.page || (scrollMode === modes.horizontal && screen);
}

function turnPage(container: HTMLElement, view: ReadingView, gesture: ScrollGesture): void {
  const { x, y } = DIRECTIONS[gesture];
  if (x + y > 0) {
    view.nextPage();
    return;
  }
  const from = view.state.page;
  view.previousPage();
  if (y === 0 || view.state.page === from) return;
  // Quem volta lendo chega pelo fim da página anterior, quando ela não cabe inteira.
  const box = container.getBoundingClientRect();
  const rect = currentSheet(container, view)?.getBoundingClientRect();
  if (rect && rect.height > box.height + 1) container.scrollTop += rect.bottom - box.bottom;
}

function currentSheet(container: HTMLElement, { state }: ReadingView): HTMLElement | null {
  return container.querySelector<HTMLElement>(`.page[data-page-number="${state.page}"]`);
}

/** Se ainda há o que rolar na vertical; a margem em volta de uma folha só não conta. */
function hasMoreBelow(
  container: HTMLElement,
  sheet: HTMLElement | null,
  direction: -1 | 0 | 1,
): boolean {
  const limit = container.scrollHeight - container.clientHeight;
  const scrollable = direction > 0 ? container.scrollTop < limit - 1 : container.scrollTop > 1;
  if (!scrollable || !sheet) return scrollable;
  const box = container.getBoundingClientRect();
  const rect = sheet.getBoundingClientRect();
  return direction > 0 ? rect.bottom > box.bottom + 1 : rect.top < box.top - 1;
}

function hasMoreAside(container: HTMLElement, direction: -1 | 0 | 1): boolean {
  const limit = container.scrollWidth - container.clientWidth;
  return direction > 0 ? container.scrollLeft < limit - 1 : container.scrollLeft > 1;
}
