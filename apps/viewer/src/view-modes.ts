// Os modos de exibição do pdf.js pelos nomes com que as preferências os guardam: ele os
// numera, e número não diz nada num arquivo nem num teste.

import { viewerLib } from "./pdfjs";
import type { ScrollModeName, SpreadModeName } from "./settings";

const { ScrollMode, SpreadMode } = viewerLib;

export const SCROLL_MODES: Record<ScrollModeName, number> = {
  vertical: ScrollMode.VERTICAL,
  horizontal: ScrollMode.HORIZONTAL,
  wrapped: ScrollMode.WRAPPED,
  page: ScrollMode.PAGE,
};

/** O nome do modo `mode` numa das tabelas daqui. */
export function modeName<Name extends string>(modes: Record<Name, number>, mode: number): Name {
  const names = Object.keys(modes) as [Name, ...Name[]];
  return names.find((name) => modes[name] === mode) ?? names[0];
}

export const SPREAD_MODES: Record<SpreadModeName, number> = {
  none: SpreadMode.NONE,
  odd: SpreadMode.ODD,
  even: SpreadMode.EVEN,
};
