// Quais documentos ficam carregados. Um PDF aberto pesa muito além do arquivo: um worker, os
// bytes outra vez, as páginas desenhadas e as miniaturas. Poucos bastam para quem vai e volta
// entre eles; os outros esperam a vez, e voltam ao ponto em que estavam.

/** Quantos documentos ficam carregados, contando o que está à vista. */
export const MAX_LOADED = 5;

/** O que se precisa saber de uma aba. */
export interface LoadableTab {
  /** O documento está carregado, ou a caminho. */
  readonly holding: boolean;
}

export class LoadedTabs<T extends LoadableTab> {
  /** As abas que já estiveram à frente, da mais antiga para a mais recente. */
  private seen: T[] = [];

  /** `tabs` são as que existem agora. */
  constructor(private readonly tabs: () => readonly T[]) {}

  /** Se a aba que chega atrás das outras já pode ficar pronta. O lugar da que está à frente, ou
   * da que ainda vai para lá, fica guardado. */
  get hasRoom(): boolean {
    const front = this.seen.at(-1);
    return this.holding().filter((tab) => tab !== front).length < MAX_LOADED - 1;
  }

  /** A aba veio para a frente. */
  show(tab: T): void {
    const tabs = this.tabs();
    this.seen = this.seen.filter((other) => other !== tab && tabs.includes(other));
    this.seen.push(tab);
  }

  /** As abas, da vista por último à vista há mais tempo; no fim, as que ninguém viu. */
  get recent(): T[] {
    const age = (tab: T): number => this.seen.indexOf(tab);
    return [...this.tabs()].sort((a, b) => age(b) - age(a));
  }

  /** As que passam da conta: primeiro as que ninguém viu, e depois as vistas há mais tempo. */
  surplus(): T[] {
    const holding = this.holding();
    const age = (tab: T): number => this.seen.indexOf(tab);
    return holding.sort((a, b) => age(a) - age(b)).slice(0, -MAX_LOADED);
  }

  private holding(): T[] {
    return this.tabs().filter((tab) => tab.holding);
  }
}
