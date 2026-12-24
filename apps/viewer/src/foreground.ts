// Se a aba está à vista: o que só faz sentido na frente da pessoa espera por isso, e sabe
// quando ela saiu.

export class Foreground {
  private visit: AbortController | null = null;
  private waiting: Array<(leaving: AbortSignal) => void> = [];

  get active(): boolean {
    return this.visit !== null;
  }

  set(active: boolean): void {
    if (active === this.active) return;
    if (!active) {
      this.visit?.abort();
      this.visit = null;
      return;
    }
    this.visit = new AbortController();
    const { signal } = this.visit;
    for (const resume of this.waiting.splice(0)) resume(signal);
  }

  /** Espera a aba vir para a frente; o sinal devolvido avisa quando ela sair. */
  arrival(): Promise<AbortSignal> {
    if (this.visit) return Promise.resolve(this.visit.signal);
    return new Promise((resolve) => {
      this.waiting.push(resolve);
    });
  }
}
