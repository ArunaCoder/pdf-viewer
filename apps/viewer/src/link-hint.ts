// Para onde leva o link sob o mouse ou com o foco, no canto da janela, como nos navegadores: o
// texto dele é o autor do documento quem escreve, e pode não ter nada a ver com o destino.

import { clear, el } from "./dom";
import { isInternalLink } from "./page-link";

/** Liga a dica à janela inteira. */
export function installLinkHint(): void {
  // O leitor de tela já lê o endereço no próprio link.
  const hint = el("div", { class: "link-hint", attrs: { "aria-hidden": "true" } });
  hint.hidden = true;
  document.body.append(hint);
  let hovered: Element | null = null;
  const update = (): void => {
    const address = addressOf(hovered) ?? addressOf(document.activeElement);
    hint.hidden = address === null;
    clear(hint);
    if (address !== null) hint.append(...partsOf(address));
  };
  document.addEventListener("pointerover", ({ target }) => {
    hovered = target as Element;
    update();
  });
  document.documentElement.addEventListener("pointerleave", () => {
    hovered = null;
    update();
  });
  document.addEventListener("focusin", update);
  document.addEventListener("focusout", ({ relatedTarget }) => {
    if (relatedTarget === null) hint.hidden = addressOf(hovered) === null;
  });
}

/** O endereço de fora do app a que `element` leva; `null` se não leva a nenhum. */
function addressOf(element: Element | null): string | null {
  const link = element?.closest<HTMLElement>("[data-destination], a[href]");
  if (!link) return null;
  if (!(link instanceof HTMLAnchorElement)) return link.dataset.destination ?? null;
  return isInternalLink(link) ? null : link.href;
}

/** O endereço, com o site — que é o que diz de quem ele é — em destaque. */
function partsOf(address: string): Node[] {
  const url = URL.parse(address);
  if (!url) return [document.createTextNode(address)];
  const plain = (text: string): Text => document.createTextNode(text);
  if (url.protocol === "mailto:") {
    return [plain("E-mail para "), el("strong", { text: url.pathname || "ninguém ainda" })];
  }
  return [
    plain(`${url.protocol}//`),
    el("strong", { text: url.host }),
    plain(`${url.pathname}${url.search}${url.hash}`),
  ];
}
