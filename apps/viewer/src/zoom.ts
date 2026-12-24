// O zoom em números: os limites, os níveis prontos e o que se digita no campo da barra.

import { formatZoom } from "./format";

export const MIN_SCALE = 0.1;
export const MAX_SCALE = 25;

/** Os níveis que o menu oferece. */
export const ZOOM_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];

/** O que dizer do que não se entende como zoom. */
export const ZOOM_RANGE = `Digite um zoom de ${formatZoom(MIN_SCALE)} a ${formatZoom(MAX_SCALE)}.`;

/** A escala de `125`, `125%` ou `87,5 %`; `null` se não é um zoom, ou se passa dos limites. */
export function scaleFromText(text: string): number | null {
  const [, digits] = /^\s*(\d+(?:[.,]\d+)?)\s*%?\s*$/.exec(text) ?? [];
  if (digits === undefined) return null;
  const scale = Number(digits.replace(",", ".")) / 100;
  return scale >= MIN_SCALE && scale <= MAX_SCALE ? scale : null;
}
