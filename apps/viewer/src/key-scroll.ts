// A rolagem pelo teclado com o foco no documento. Quem rola é o navegador, com a animação dele;
// mas às vezes ele aceita a tecla e abandona a rolagem no meio, ou antes de ela andar: é o que
// acontece à tecla que chega quando a animação da anterior está acabando, e a algumas logo depois
// de um zoom. O app guarda aonde a tecla levaria e, se o navegador parou antes, completa.

interface Point {
  readonly x: number;
  readonly y: number;
}

/** A rolagem que uma tecla pediu ao navegador e ainda não terminou. */
interface Roll {
  readonly container: HTMLElement;
  readonly from: Point;
  readonly to: Point;
  /** A altura do documento quando ela começou: o zoom a muda, e o destino deixa de valer. */
  readonly height: number;
  /** Quanto pode faltar no fim: o navegador arredonda cada passo, um pixel no máximo. */
  readonly slack: number;
  /** Se ainda cabe ao app completá-la. */
  pending: boolean;
}

let roll: Roll | null = null;
const watched = new WeakSet<HTMLElement>();

/** O navegador vai rolar `container` em `by` pixels, por uma tecla: garante que ele chegue lá. */
export function followKeyScroll(container: HTMLElement, by: Point): void {
  watch(container);
  const at = positionOf(container);
  // A tecla que chega no meio da rolagem anterior soma-se ao destino dela.
  const last = roll && isUnderWay(roll, container) ? roll : null;
  const base = last?.to ?? at;
  const to = {
    x: clamp(base.x + by.x, container.scrollWidth - container.clientWidth),
    y: clamp(base.y + by.y, container.scrollHeight - container.clientHeight),
  };
  const slack = (last?.slack ?? 0) + 1;
  roll = { container, from: at, to, height: container.scrollHeight, slack, pending: true };
}

/** Rola `container` em `by` pixels como o navegador faria, pela tecla que não chegou a ele. */
export function scrollByKey(container: HTMLElement, by: Point): void {
  followKeyScroll(container, by);
  if (roll) animate(container, roll.to);
}

function animate(container: HTMLElement, { x, y }: Point): void {
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  container.scrollTo({ left: x, top: y, behavior: still ? "instant" : "smooth" });
}

function watch(container: HTMLElement): void {
  if (watched.has(container)) return;
  if (!watched.has(document.documentElement)) {
    watched.add(document.documentElement);
    // Quem clica, gira a roda ou aperta outra tecla no meio do caminho já não quer o fim dele.
    const passive = { capture: true, passive: true };
    window.addEventListener("pointerdown", drop, passive);
    window.addEventListener("wheel", drop, passive);
    window.addEventListener("keydown", release, passive);
  }
  watched.add(container);
  container.addEventListener("scrollend", () => settle(container));
}

function drop(): void {
  roll = null;
}

/** A tecla, se for de rolagem, ainda parte do destino da anterior. */
function release(): void {
  if (roll) roll.pending = false;
}

function settle(container: HTMLElement): void {
  if (roll?.container !== container) return;
  const { to, slack, pending } = roll;
  const short = isUnderWay(roll, container) && distance(positionOf(container), to) > slack;
  if (!pending || !short) {
    roll = null;
    return;
  }
  roll.pending = false;
  animate(container, to);
}

/** Se `container` ainda está entre a saída e o destino: um salto ou o zoom o tiram do caminho. */
function isUnderWay({ from, to, height, ...started }: Roll, container: HTMLElement): boolean {
  const { x, y } = positionOf(container);
  return (
    started.container === container &&
    height === container.scrollHeight &&
    between(x, from.x, to.x) &&
    between(y, from.y, to.y)
  );
}

function positionOf(container: HTMLElement): Point {
  return { x: container.scrollLeft, y: container.scrollTop };
}

function distance(a: Point, b: Point): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

function between(value: number, from: number, to: number): boolean {
  return value >= Math.min(from, to) - 1 && value <= Math.max(from, to) + 1;
}

function clamp(value: number, limit: number): number {
  return Math.min(Math.max(0, value), Math.max(0, limit));
}
