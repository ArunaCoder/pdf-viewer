// O trecho que um realce, um sublinhado ou um riscado marca. O PDF guarda só onde a marca está;
// as palavras saem do texto da página que fica debaixo dela.

import { quadsContain } from "./annotation-boxes";

/** Um pedaço do texto da página, como o pdf.js o entrega. */
export interface TextPiece {
  readonly str: string;
  readonly transform: readonly number[];
  readonly width: number;
  readonly height: number;
  readonly hasEOL: boolean;
}

/** Uma palavra e o ponto do meio dela, no espaço da página. */
export interface Word {
  readonly text: string;
  readonly point: readonly [x: number, y: number];
  /** Continua a anterior, sem espaço entre as duas. */
  readonly glued: boolean;
}

/** Além disto o trecho é cortado, com reticências. */
const MAX_QUOTE = 400;
/** A altura do meio das letras minúsculas, em alturas da linha. */
const MIDDLE = 0.3;

/**
 * As palavras da página. `measure` dá a largura de um texto numa fonte qualquer: o pdf.js só
 * diz a do pedaço inteiro, e ela é repartida entre as palavras na mesma proporção.
 */
export function wordsOf(
  pieces: readonly TextPiece[],
  measure: (text: string) => number = (text) => text.length,
): Word[] {
  const words: Word[] = [];
  let glued = false;
  for (const { str, transform, width, height, hasEOL } of pieces) {
    const [a = 1, b = 0, , , left = 0, base = 0] = transform;
    const length = Math.hypot(a, b) || 1;
    const [ux, uy] = [a / length, b / length];
    const parts = (str.match(/\s+|\S+/gu) ?? []).map((text) => ({ text, size: measure(text) }));
    const scale = width / (parts.reduce((sum, { size }) => sum + size, 0) || 1);
    let before = 0;
    for (const { text, size } of parts) {
      const along = (before + size / 2) * scale;
      const up = height * MIDDLE;
      before += size;
      const blank = text.trim() === "";
      if (!blank) {
        words.push({
          text,
          glued,
          point: [left + ux * along - uy * up, base + uy * along + ux * up],
        });
      }
      glued = !blank;
    }
    if (hasEOL) glued = false;
  }
  return words;
}

/** O texto debaixo dos `/QuadPoints`; vazio se a página não tem texto ali. */
export function quoteUnder(words: readonly Word[], quads: ArrayLike<number>): string {
  let quote = "";
  for (const { text, point, glued } of words) {
    if (!quadsContain(quads, point)) continue;
    quote += quote === "" || glued ? text : ` ${text}`;
    if (quote.length > MAX_QUOTE) return `${quote.slice(0, MAX_QUOTE).trimEnd()}…`;
  }
  return quote;
}
