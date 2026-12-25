// O nome dentro da aba: escrito para a largura que ela tem, e escrito de novo quando ela muda.
// O corte é medido aqui, e não deixado para as reticências do navegador, que só param entre duas
// letras e deixariam um vão antes do fim do nome.

import { fittedName } from "./document-names";
import { el } from "./dom";

export class TabNames {
  private readonly names = new Map<Element, string>();
  private readonly context = document.createElement("canvas").getContext("2d");
  private readonly resized = new ResizeObserver((entries) => {
    for (const { target, contentRect } of entries) this.write(target, contentRect.width);
  });

  constructor() {
    // Com a letra do app no lugar da provisória, as medidas são outras.
    document.fonts.addEventListener("loadingdone", () => {
      for (const label of this.names.keys()) this.measureAgain(label);
    });
  }

  /** O nome de uma aba nova. */
  build(name: string): HTMLElement {
    const label = el("span", { class: "tab-label", text: name });
    this.names.set(label, name);
    this.resized.observe(label);
    // O nome inteiro fica também no elemento de fora: é ele que dá à aba a largura que ela pede.
    return el("span", { class: "tab-name", dataset: { name } }, [label]);
  }

  /** A aba saiu da faixa. */
  drop(tab: Element): void {
    const label = tab.querySelector(".tab-label");
    if (!label) return;
    this.resized.unobserve(label);
    this.names.delete(label);
  }

  private measureAgain(label: Element): void {
    this.resized.unobserve(label);
    this.resized.observe(label);
  }

  private write(label: Element, width: number): void {
    const { context } = this;
    const name = this.names.get(label);
    // Sem largura, a faixa está escondida.
    if (!context || name === undefined || width === 0) return;
    // Parte por parte: no alto contraste o navegador devolve a forma curta, `font`, vazia.
    const { fontWeight, fontSize, fontFamily } = getComputedStyle(label);
    context.font = `${fontWeight} ${fontSize} ${fontFamily}`;
    const text = fittedName(name, (candidate) => context.measureText(candidate).width <= width);
    if (label.textContent !== text) label.textContent = text;
  }
}
