// O que se diz só a quem usa leitor de tela, quando a janela mudou sem que o foco saísse do
// lugar.

import { el } from "./dom";

/** Quem passa dez páginas seguidas ouve só a última. */
const PAUSE_MS = 400;
/** Dita, a frase sai: quem percorre a janela depois não a encontra, já velha. */
const KEEP_MS = 4000;

const region = el("div", { class: "visually-hidden", attrs: { role: "status" } });
let timer = 0;

/** Antes da primeira frase: o leitor de tela só anuncia o que entra numa região que já conhecia. */
export function mountAnnouncer(): void {
  document.body.append(region);
}

/** Diz, daqui a um instante, o que `phrase` der então. */
export function announce(phrase: () => string): void {
  window.clearTimeout(timer);
  region.textContent = "";
  timer = window.setTimeout(() => {
    region.textContent = phrase();
    timer = window.setTimeout(() => {
      region.textContent = "";
    }, KEEP_MS);
  }, PAUSE_MS);
}
