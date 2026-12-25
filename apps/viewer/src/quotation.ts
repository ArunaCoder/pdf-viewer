// A citação de um trecho: o texto entre aspas, o arquivo e a página de que ele saiu.

import { pdfjsLib } from "./pdfjs";

/** As páginas, na ordem, que têm texto dentro de `range`; vazio se ele não começa no texto. */
export function quotedPages(range: Range, root: HTMLElement): number[] {
  const { startContainer: start } = range;
  // Quem selecionou o documento inteiro começa antes das páginas, e não cita um trecho.
  if (!(start instanceof Element ? start : start.parentElement)?.closest(".textLayer")) return [];
  return [...root.querySelectorAll<HTMLElement>(".page .textLayer")]
    .filter((text) => hasTextIn(range, text))
    .map((text) => Number(text.closest<HTMLElement>(".page")?.dataset.pageNumber));
}

/** O clique triplo termina no começo da página seguinte, sem nada dela. */
function hasTextIn(range: Range, text: HTMLElement): boolean {
  if (!range.intersectsNode(text)) return false;
  const part = document.createRange();
  part.selectNodeContents(text);
  if (part.compareBoundaryPoints(Range.START_TO_START, range) < 0) {
    part.setStart(range.startContainer, range.startOffset);
  }
  if (part.compareBoundaryPoints(Range.END_TO_END, range) > 0) {
    part.setEnd(range.endContainer, range.endOffset);
  }
  return part.toString().trim() !== "";
}

/** `"o trecho" (parecer.pdf, p. 12)` e, de uma página a outra, `p. 12-13`. */
export function quotation(text: string, file: string, pages: readonly string[]): string {
  // A quebra de linha é da página, e não da frase.
  const quoted = pdfjsLib.normalizeUnicode(text).replace(/\s+/g, " ").trim();
  const ends = [...new Set([pages[0], pages.at(-1)])];
  return `"${quoted}" (${file}, p. ${ends.join("-")})`;
}
