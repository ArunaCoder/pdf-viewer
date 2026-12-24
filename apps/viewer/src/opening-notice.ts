// O aviso de que um arquivo está abrindo. Quase todo PDF abre num piscar, e para ele o aviso
// só daria susto; o que mora num servidor lento ou ainda desce da nuvem leva segundos, e sem
// aviso a janela parece ter ignorado o pedido.

import { el } from "./dom";

/** Quanto esperar antes de avisar. */
const SHOW_AFTER_MS = 400;

/** Quando a demora já pede explicação. */
const EXPLAIN_AFTER_MS = 8000;

export class OpeningNotice {
  /** Fica na página mesmo vazio: o leitor de tela só anuncia o que muda numa região que já
   * existia. */
  readonly root = el("div", { class: "opening", attrs: { role: "status" } });
  private names: readonly string[] = [];
  private timers: number[] = [];
  private visible = false;
  private slow = false;

  /** Os arquivos que estão abrindo agora; vazio quando não há nenhum. */
  update(names: readonly string[]): void {
    const wasIdle = this.names.length === 0;
    this.names = names;
    if (names.length === 0) this.reset();
    else if (wasIdle) this.schedule();
    this.render();
  }

  private schedule(): void {
    this.timers = [
      window.setTimeout(() => {
        this.visible = true;
        this.render();
      }, SHOW_AFTER_MS),
      window.setTimeout(() => {
        this.slow = true;
        this.render();
      }, EXPLAIN_AFTER_MS),
    ];
  }

  private reset(): void {
    for (const timer of this.timers) window.clearTimeout(timer);
    this.timers = [];
    this.visible = false;
    this.slow = false;
  }

  private render(): void {
    if (!this.visible) {
      this.root.replaceChildren();
      return;
    }
    this.root.replaceChildren(
      el("div", { class: "opening-card" }, [
        el("span", { class: "spinner", attrs: { "aria-hidden": "true" } }),
        el("span", { class: "opening-text" }, [
          el("strong", { text: openingLabel(this.names) }),
          this.slow
            ? el("span", {
                text: "Está demorando. O arquivo pode estar numa rede lenta ou ainda descendo da nuvem.",
              })
            : null,
        ]),
      ]),
    );
  }
}

/** O que está abrindo, em uma linha. */
export function openingLabel(names: readonly string[]): string {
  const [first = "", ...others] = names;
  return others.length === 0 ? `Abrindo ${first}…` : `Abrindo ${first} e mais ${others.length}…`;
}
