// Voltar e avançar dentro de um documento, como no navegador: cada salto guarda o ponto de
// leitura de onde se saiu. É uma pilha por aba, e não o `window.history`, que é um só para a
// janela e misturaria os documentos.

/** Um ponto de leitura: a página, o canto visível em coordenadas do PDF e o zoom. */
export interface ReadingPosition {
  page: number;
  left: number;
  top: number;
  scale: string;
}

const LIMIT = 100;

export class NavigationHistory {
  private readonly past: ReadingPosition[] = [];
  private readonly future: ReadingPosition[] = [];

  get canGoBack(): boolean {
    return this.past.length > 0;
  }

  get canGoForward(): boolean {
    return this.future.length > 0;
  }

  /** Segue de onde `other` parou: é o histórico do mesmo documento, noutra aba. */
  continueFrom(other: NavigationHistory): void {
    this.past.push(...other.past);
    this.future.push(...other.future);
  }

  /** Registra o ponto de que um salto parte. O que havia para avançar deixa de valer. */
  leave(from: ReadingPosition): void {
    this.future.length = 0;
    const last = this.past.at(-1);
    if (last && samePlace(last, from)) return;
    this.past.push(from);
    if (this.past.length > LIMIT) this.past.shift();
  }

  /** O ponto anterior a `here`, ou `null` quando não há. */
  back(here: ReadingPosition): ReadingPosition | null {
    return step(this.past, this.future, here);
  }

  /** O ponto de que se voltou, ou `null` quando não há. */
  forward(here: ReadingPosition): ReadingPosition | null {
    return step(this.future, this.past, here);
  }
}

/** Tira de `source` o próximo ponto que não é o atual e guarda o atual em `target`. */
function step(
  source: ReadingPosition[],
  target: ReadingPosition[],
  here: ReadingPosition,
): ReadingPosition | null {
  for (let next = source.pop(); next; next = source.pop()) {
    if (samePlace(next, here)) continue;
    target.push(here);
    return next;
  }
  return null;
}

/** A menos de um ponto (1/72 de polegada) de distância, é o mesmo lugar. */
function samePlace(a: ReadingPosition, b: ReadingPosition): boolean {
  return (
    a.page === b.page &&
    a.scale === b.scale &&
    Math.abs(a.left - b.left) < 1 &&
    Math.abs(a.top - b.top) < 1
  );
}
