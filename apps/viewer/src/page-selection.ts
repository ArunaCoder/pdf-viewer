// As páginas que a pessoa selecionou nas miniaturas, com as regras das listas do Windows: Ctrl
// põe e tira uma, Shift vai da última escolhida até a de agora.

export class PageSelection {
  private readonly chosen = new Set<number>();
  /** A última página escolhida, de onde o Shift conta. */
  private anchor = 1;

  /** As páginas, em ordem. */
  get pages(): number[] {
    return [...this.chosen].sort((a, b) => a - b);
  }

  get size(): number {
    return this.chosen.size;
  }

  has(page: number): boolean {
    return this.chosen.has(page);
  }

  toggle(page: number): void {
    if (!this.chosen.delete(page)) this.chosen.add(page);
    this.anchor = page;
  }

  /** Da última escolhida até `page`, no lugar do que havia. */
  extendTo(page: number): void {
    this.chosen.clear();
    const last = Math.max(this.anchor, page);
    for (let each = Math.min(this.anchor, page); each <= last; each += 1) this.chosen.add(each);
  }

  all(count: number): void {
    for (let page = 1; page <= count; page += 1) this.chosen.add(page);
  }

  /** Solta tudo; o Shift passa a contar de `page`. */
  clear(page = this.anchor): void {
    this.chosen.clear();
    this.anchor = page;
  }
}
