// Os links que o pdf.js desenha sobre a página.

/**
 * Se o link leva a um ponto do próprio documento, ou é um comando dele: quem o cumpre é o
 * pdf.js, que o desenha só com a âncora. O link de fora traz o endereço inteiro, e pode ser
 * qualquer um — inclusive o da página do app.
 */
export function isInternalLink(link: HTMLAnchorElement): boolean {
  const href = link.getAttribute("href") ?? "";
  return href === "" || href.startsWith("#");
}
