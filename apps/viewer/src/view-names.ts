// Os nomes dos modos de ver o documento: os mesmos no menu da barra e nas Configurações.

import type { Settings } from "./settings";

export const SCROLL_NAMES: Record<Settings["reading"]["scrollMode"], string> = {
  vertical: "Vertical",
  horizontal: "Horizontal",
  wrapped: "Várias por linha",
  page: "Uma página por vez",
};

export const SPREAD_NAMES: Record<Settings["reading"]["spreadMode"], string> = {
  none: "Não",
  odd: "Em pares",
  even: "Em pares, com a capa separada",
};

/** A largura da janela, sem a página passar do tamanho em que o pdf.js para de ampliá-la. */
export const AUTO_ZOOM_NAME = "Automático (até 125%)";
