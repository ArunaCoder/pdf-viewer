// O que um giro da roda (ou dois dedos no touchpad) quer dizer, em funções puras.

/** O que a leitura da roda usa do `WheelEvent`. */
export interface WheelLike {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  shiftKey: boolean;
}

/** Um dente da roda, em pixels, no Windows com a configuração de fábrica. */
const NOTCH = 100;
const LINE = NOTCH / 3;
/** Quanto um dente da roda com Ctrl amplia. */
const NOTCH_ZOOM = 1.1;
/** Acima disto por evento não é pinça: ela chega em dezenas de passos miúdos. */
const PINCH_LIMIT = 50;

function toPixels(delta: number, mode: number): number {
  if (mode === WheelEvent.DOM_DELTA_LINE) return delta * LINE;
  if (mode === WheelEvent.DOM_DELTA_PAGE) return delta * NOTCH;
  return delta;
}

/**
 * Por quanto multiplicar o zoom. A pinça do touchpad chega como roda com `ctrlKey` ligado e
 * sem a tecla apertada, e o delta dela é o logaritmo da abertura dos dedos; a roda de
 * verdade amplia uma porcentagem fixa por dente.
 */
export function zoomFactor(event: WheelLike, ctrlPressed: boolean): number {
  const delta = toPixels(event.deltaY, event.deltaMode);
  const pinch = !ctrlPressed && Math.abs(delta) < PINCH_LIMIT;
  return pinch ? Math.exp(-delta / 100) : NOTCH_ZOOM ** (-delta / NOTCH);
}

/**
 * Para onde a roda leva o documento quando não é para onde o navegador levaria, ou `null`
 * quando é. Com as páginas em fila horizontal a roda anda na fila; o Shift troca o eixo nos
 * dois casos.
 */
export function wheelScroll(
  event: WheelLike,
  horizontal: boolean,
): { left: number; top: number } | null {
  const x = toPixels(event.deltaX, event.deltaMode);
  const y = toPixels(event.deltaY, event.deltaMode);
  if (horizontal) {
    if (event.shiftKey) return { left: 0, top: y || x };
    return Math.abs(x) >= Math.abs(y) ? null : { left: y, top: 0 };
  }
  return event.shiftKey && x === 0 ? { left: y, top: 0 } : null;
}

const GESTURE_PAUSE_MS = 150;
const TURN_PAUSE_MS = 250;

/**
 * Quando a roda vira a página no modo de uma página por vez. Só o giro que já começa na
 * borda da página vira; o que a rolou até a borda, com a inércia do touchpad junto, para ali.
 */
export class PageTurner {
  private travelled = 0;
  private lastEvent = Number.NEGATIVE_INFINITY;
  private lastTurn = Number.NEGATIVE_INFINITY;
  private scrolled = false;

  /** `1` para a próxima página, `-1` para a anterior, `0` para ficar. */
  turn(event: WheelLike, atEdge: boolean, now: number): -1 | 0 | 1 {
    const delta = toPixels(event.deltaY, event.deltaMode);
    if (now - this.lastEvent > GESTURE_PAUSE_MS) {
      this.scrolled = false;
      this.travelled = 0;
    }
    this.lastEvent = now;
    if (!atEdge) this.scrolled = true;
    if (this.scrolled) return 0;
    if (Math.sign(delta) !== Math.sign(this.travelled)) this.travelled = 0;
    this.travelled += delta;
    if (Math.abs(this.travelled) < NOTCH / 2 || now - this.lastTurn < TURN_PAUSE_MS) return 0;
    this.travelled = 0;
    this.lastTurn = now;
    return delta > 0 ? 1 : -1;
  }
}
