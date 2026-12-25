// O carregamento do pdf.js. O `pdf_viewer.mjs` (visualizador, busca, links) não importa a
// biblioteca: lê `globalThis.pdfjsLib`. Por isso este módulo publica a global **antes** de
// importá-lo, num `import()` dinâmico — um `import` estático seria içado para antes da
// atribuição e acharia a global vazia.

import * as pdfjsLib from "pdfjs-dist";

import { AnnotationEditorLayer, AnnotationLayer } from "./annotation-layer";

Object.assign(globalThis, { pdfjsLib: { ...pdfjsLib, AnnotationLayer, AnnotationEditorLayer } });
// A cópia do `vite.config.ts`, que não para na primeira página ilegível.
pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.mjs";

export const viewerLib = await import("pdfjs-dist/web/pdf_viewer.mjs");

export { pdfjsLib };

/** Os ícones das anotações sem aparência própria (nota, clipe), da mesma cópia. */
export const IMAGE_RESOURCES_PATH = "/pdfjs/images/";

/**
 * Os textos que o pdf.js mostra, em português. Uma instância por documento, com `destroy()` ao
 * fechá-lo: ela observa o DOM que traduz, e compartilhada seguraria os documentos fechados. O
 * catálogo é o que `index.html` aponta em `application/l10n`.
 */
export function createL10n() {
  return new viewerLib.GenericL10n("pt-BR");
}

/**
 * A maior imagem que se desenha, em pixels: uma folha A0 digitalizada a 600 pontos por polegada
 * tem 558 milhões. Um arquivo de 1 MB consegue declarar uma dez vezes maior, e o pdf.js gasta
 * gigabytes nela antes de desistir; com o teto, a página sai sem a imagem.
 */
const MAX_IMAGE_PIXELS = 600_000_000;

/**
 * Como o pdf.js abre todo documento: o teto das imagens e onde ele acha os recursos que busca
 * em runtime — copiados para `public/pdfjs/` pelo `vite.config.ts` e servidos pela origem do app.
 */
export const OPEN_OPTIONS = {
  maxImageSize: MAX_IMAGE_PIXELS,
  cMapUrl: "/pdfjs/cmaps/",
  cMapPacked: true,
  standardFontDataUrl: "/pdfjs/standard_fonts/",
  wasmUrl: "/pdfjs/wasm/",
  iccUrl: "/pdfjs/iccs/",
} as const;

export type PDFDocumentProxy = import("pdfjs-dist").PDFDocumentProxy;
export type PDFPageProxy = import("pdfjs-dist").PDFPageProxy;
export type PDFDocumentLoadingTask = import("pdfjs-dist").PDFDocumentLoadingTask;
export type PDFViewer = InstanceType<typeof viewerLib.PDFViewer>;
export type EventBus = InstanceType<typeof viewerLib.EventBus>;
export type PDFLinkService = InstanceType<typeof viewerLib.PDFLinkService>;
export type PDFFindController = InstanceType<typeof viewerLib.PDFFindController>;
