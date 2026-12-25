// Quem está à mostra e quem manda. Há sempre no máximo um documento em uso, que é o da barra, dos
// atalhos e da janela; com a tela dividida, outro fica ao lado dele. Um documento nunca está dos
// dois lados.

export class Panes<T> {
  private current: T | null = null;
  /** Os dois à mostra, o da esquerda primeiro; `null` com a tela inteira para um só. */
  private pair: readonly [T, T] | null = null;

  /** O documento em uso. */
  get active(): T | null {
    return this.current;
  }

  /** O outro, com a tela dividida. */
  get beside(): T | null {
    return this.pair?.find((view) => view !== this.current) ?? null;
  }

  get divided(): boolean {
    return this.pair !== null;
  }

  includes(view: T): boolean {
    return this.pair?.includes(view) ?? view === this.current;
  }

  /** Os que aparecem, da esquerda para a direita; com `alone`, só o que está em uso. */
  shown(alone = false): readonly T[] {
    if (this.pair && !alone) return this.pair;
    return this.current === null ? [] : [this.current];
  }

  /** Passa o uso a `view`. Se ele não está à mostra, toma o lugar do que estava em uso. */
  use(view: T | null): void {
    const { current, pair } = this;
    this.current = view;
    if (view === null) this.pair = null;
    else if (pair && current !== null && !pair.includes(view)) this.replaceIn(pair, current, view);
  }

  /** Põe `view` ao lado do que está em uso, no lugar do que estava lá; `false` se não há como. */
  divide(view: T): boolean {
    const { beside, current, pair } = this;
    if (current === null || view === current) return false;
    if (pair && beside !== null) this.replaceIn(pair, beside, view);
    else this.pair = [current, view];
    return true;
  }

  /** O documento em uso volta a ocupar a tela toda. */
  unite(): void {
    this.pair = null;
  }

  /** `next` é o mesmo documento que `old`, noutra aba: fica onde ele estava. */
  replace(old: T, next: T): void {
    if (this.pair) this.replaceIn(this.pair, old, next);
    if (this.current === old) this.current = next;
  }

  /** A aba de `view` fechou. Quem estava ao lado dela fica com a tela; sem ninguém, `next`. */
  close(view: T, next: T | null): void {
    const { pair } = this;
    if (pair?.includes(view)) {
      this.pair = null;
      this.current = pair.find((other) => other !== view) ?? null;
    } else if (this.current === view) {
      this.current = next;
    }
  }

  private replaceIn([left, right]: readonly [T, T], old: T, next: T): void {
    this.pair = [left === old ? next : left, right === old ? next : right];
  }
}
