// O aviso de que um arquivo está abrindo. Quase todo PDF abre num piscar, e para ele não há
// aviso; o que mora num servidor lento ou ainda desce da nuvem leva segundos, e sem aviso a
// janela parece ter ignorado o pedido.

import { type Progress, showProgress } from "./ui";

/** Quando a demora já pede explicação. */
const EXPLAIN_AFTER_MS = 8000;

export class OpeningNotice {
  private progress: Progress | null = null;
  private names: readonly string[] = [];
  private slow = false;
  private timer = 0;

  /** Os arquivos que estão abrindo agora; vazio quando não há nenhum. */
  update(names: readonly string[]): void {
    this.names = names;
    if (names.length === 0) this.end();
    else if (this.progress) this.render();
    else this.begin();
  }

  private begin(): void {
    this.progress = showProgress(openingLabel(this.names, false));
    this.timer = window.setTimeout(() => {
      this.slow = true;
      this.render();
    }, EXPLAIN_AFTER_MS);
  }

  private render(): void {
    this.progress?.update(openingLabel(this.names, this.slow));
  }

  private end(): void {
    window.clearTimeout(this.timer);
    this.progress?.end();
    this.progress = null;
    this.slow = false;
  }
}

/** O que está abrindo e, se já demora, por que pode ser. */
export function openingLabel(names: readonly string[], slow: boolean): string {
  const [first = "", ...others] = names;
  const label =
    others.length === 0 ? `Abrindo ${first}…` : `Abrindo ${first} e mais ${others.length}…`;
  return slow
    ? `${label} Está demorando: o arquivo pode estar numa rede lenta ou ainda descendo da nuvem.`
    : label;
}
