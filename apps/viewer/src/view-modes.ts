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

export const SPREAD_MODES: Record<SpreadModeName, number> = {
  none: SpreadMode.NONE,
  odd: SpreadMode.ODD,
  even: SpreadMode.EVEN,
};
