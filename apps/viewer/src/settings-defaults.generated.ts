// Gerado por `settings::tests::generated_settings_match_the_defaults` (src-tauri/src/settings.rs).
// Não edite: rode `REGENERATE=1 cargo test -p pdf-viewer generated_settings` após mudar
// as preferências.

import type { Settings } from "./settings";

export const DEFAULT_SETTINGS: Settings = {
  annotation: {
    author: "",
    drawingColor: "#d41111",
    drawingOpacity: 100,
    drawingSize: 3,
    highlightColor: "#ffec5c",
    highlightSize: 12,
    textColor: "#000000",
    textSize: 14,
  },
  appearance: {
    sidebarWidth: 248,
    theme: "system",
  },
  attachments: {
    notice: true,
  },
  forms: {
    calculate: true,
  },
  links: {
    trustedSites: [],
  },
  privacy: {
    rememberDocuments: true,
    restoreTabs: true,
    resumeReading: true,
  },
  reading: {
    nightMode: false,
    scrollMode: "vertical",
    sidebar: true,
    spreadMode: "none",
    zoom: "auto",
  },
  updates: {
    check: true,
  },
};

/** A faixa que a largura da barra lateral aceita, em pixels. */
export const SIDEBAR_WIDTH = { min: 200, max: 420 };
