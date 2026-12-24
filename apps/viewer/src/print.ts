// Imprimir o documento: pergunta o que sai, desenha as páginas com o pdf.js e as entrega ao
// `window.print()`.
//
// O papel recebe imagens das páginas, e não o PDF entregue ao leitor embutido no WebView2:
// assim o arquivo — entrada hostil — não passa por um segundo leitor, a CSP continua sem
// `frame-src`, e o que sai é o que a tela mostra, com os campos preenchidos e a rotação.
// Impressora, cópias e frente e verso são da janela do sistema.

import { error as logError } from "@tauri-apps/plugin-log";

import { el } from "./dom";
import { pageName } from "./page-labels";
import { type PDFDocumentProxy, pdfjsLib } from "./pdfjs";
import { explainDenied, optionsForm, type PrintOptions, progressView } from "./print-dialog";
import {
  layoutSheet,
  PAPERS,
  points,
  printResolution,
  type SheetLayout,
  sheetStyles,
} from "./print-plan";
import { button, modal, toast } from "./ui";

export interface PrintSource {
  pdf: PDFDocumentProxy;
  name: string;
  /** A página à vista, que a opção "Página atual" imprime. */
  page: number;
  /** Os números que o documento dá às páginas, quando não são os da posição. */
  labels: string[] | null;
  /** A rotação da vista, somada à de cada página. */
  rotation: number;
}

interface PreparedSheet {
  layout: SheetLayout;
  image: Blob;
}

let opening = false;

/**
 * Pergunta o que imprimir, desenha as páginas e abre a janela de impressão do sistema. Com
 * outro diálogo aberto não faz nada: o atalho repetido não empilha um segundo.
 */
export async function printDocument(source: PrintSource): Promise<void> {
  if (opening || document.querySelector("dialog[open]")) return;
  opening = true;
  try {
    const permissions = await source.pdf.getPermissions().finally(() => {
      opening = false;
    });
    const { PRINT, PRINT_HIGH_QUALITY } = pdfjsLib.PermissionFlag;
    if (permissions !== null && !permissions.has(PRINT)) {
      await explainDenied(source.name);
      return;
    }
    const lowOnly = permissions !== null && !permissions.has(PRINT_HIGH_QUALITY);
    const sheets = await askAndPrepare(source, lowOnly);
    if (sheets) await sendToPrinter(sheets, source.name);
  } catch (error) {
    releaseSheets?.();
    void logError(`print failed: ${String(error)}`);
    toast("error", "Não foi possível imprimir este documento.");
  }
}

// ── O diálogo ───────────────────────────────────────────────────────────────

/** As folhas prontas, ou `null` se o usuário desistir em qualquer ponto. */
async function askAndPrepare(
  source: PrintSource,
  lowOnly: boolean,
): Promise<PreparedSheet[] | null> {
  const { body, footer, close, closed } = modal({
    title: "Imprimir",
    subtitle: source.name,
    icon: "printer",
    size: "md",
  });
  const leaving = new AbortController();
  let prepared: PreparedSheet[] | null = null;

  const prepare = async (options: PrintOptions): Promise<void> => {
    const progress = progressView(options.pages.length);
    const cancel = button({ label: "Cancelar", onClick: close });
    body.replaceChildren(progress.root);
    footer.replaceChildren(cancel);
    cancel.focus();
    try {
      prepared = await drawSheets(source, options, lowOnly, progress.advance, leaving.signal);
      close();
    } catch (error) {
      if (leaving.signal.aborted) return;
      void logError(`print preparation failed: ${String(error)}`);
      const back = button({ label: "Fechar", variant: "primary", onClick: close });
      body.replaceChildren(
        el("p", {
          class: "field-error",
          text: `Não foi possível preparar a página ${pageName(source.labels, progress.current(), source.pdf.numPages)} para imprimir.`,
          attrs: { role: "alert" },
        }),
      );
      footer.replaceChildren(back);
      back.focus();
    }
  };

  const form = optionsForm(
    { current: source.page, total: source.pdf.numPages, labels: source.labels },
    lowOnly,
    (options) => void prepare(options),
  );
  body.append(form.root);
  footer.append(
    button({ label: "Cancelar", onClick: close }),
    button({
      label: "Imprimir",
      icon: "printer",
      variant: "primary",
      attrs: { type: "submit", form: form.root.id },
    }),
  );
  form.focus();
  await closed;
  leaving.abort();
  return prepared;
}

// ── As páginas ──────────────────────────────────────────────────────────────

/** Desenha uma página de cada vez; só a imagem comprimida fica na memória. */
async function drawSheets(
  source: PrintSource,
  options: PrintOptions,
  lowOnly: boolean,
  advance: (page: number, done: number) => void,
  signal: AbortSignal,
): Promise<PreparedSheet[]> {
  const { pdf, rotation } = source;
  const { pages } = options;
  const paper = options.paper === null ? null : PAPERS[options.paper];
  // Uma fotografia do que foi preenchido e anotado, a mesma para o trabalho inteiro.
  const storage = pdf.annotationStorage.print;
  const canvas = el("canvas");
  const sheets: PreparedSheet[] = [];
  try {
    for (const [done, number] of pages.entries()) {
      advance(number, done);
      const page = await pdf.getPage(number);
      signal.throwIfAborted();
      const turned = (page.rotate + rotation) % 360;
      const layout = layoutSheet(page.getViewport({ scale: 1, rotation: turned }), paper);
      const dpi = printResolution(layout.image, pages.length, lowOnly);
      const viewport = page.getViewport({ scale: (layout.scale * dpi) / 72, rotation: turned });
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const task = page.render({
        canvas,
        viewport,
        intent: "print",
        annotationMode: pdfjsLib.AnnotationMode.ENABLE_STORAGE,
        printAnnotationStorage: storage,
      });
      const cancel = (): void => task.cancel();
      signal.addEventListener("abort", cancel);
      await task.promise.finally(() => signal.removeEventListener("abort", cancel));
      sheets.push({ layout, image: await compress(canvas) });
      signal.throwIfAborted();
    }
  } finally {
    // O canvas grande não espera o coletor de lixo.
    canvas.width = 0;
    canvas.height = 0;
  }
  return sheets;
}

/** Acima disto, em bytes por ponto, a página é fotografia: o PNG não a comprime. */
const PHOTO_BYTES_PER_PIXEL = 0.5;

/** PNG, que mantém a letra nítida; a página digitalizada, que nele pesa várias vezes mais, em JPEG. */
async function compress(canvas: HTMLCanvasElement): Promise<Blob> {
  const png = await toBlob(canvas, "image/png");
  if (png.size <= canvas.width * canvas.height * PHOTO_BYTES_PER_PIXEL) return png;
  return toBlob(canvas, "image/jpeg", 0.92);
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error(`could not encode the page as ${type}`))),
      type,
      quality,
    );
  });
}

// ── A impressão ─────────────────────────────────────────────────────────────

/**
 * Quanto as folhas esperam depois do `afterprint`. A janela de impressão do navegador fecha
 * ao passar o trabalho para a do sistema, e esta pede a página de novo (`beforeprint`).
 */
const RELEASE_DELAY_MS = 5000;

let releaseSheets: (() => void) | null = null;

/**
 * Põe as folhas na página, onde só a impressão as vê (`styles/print.css`), e abre a janela
 * de impressão. Elas saem da memória pouco depois de a janela fechar.
 */
async function sendToPrinter(sheets: PreparedSheet[], name: string): Promise<void> {
  releaseSheets?.();
  const { css, names } = sheetStyles(sheets.map(({ layout }) => layout.sheet));
  const images = sheets.map(({ image }) =>
    el("img", { attrs: { src: URL.createObjectURL(image), alt: "" } }),
  );
  const container = el(
    "div",
    { attrs: { id: "print-sheets", "aria-hidden": "true" } },
    sheets.map(({ layout }, index) => {
      const image = images[index];
      if (image) {
        image.style.left = points(layout.image.left);
        image.style.top = points(layout.image.top);
        image.style.width = points(layout.image.width);
        image.style.height = points(layout.image.height);
      }
      const sheet = el("div", { class: "print-sheet" }, [image]);
      sheet.style.setProperty("page", names[index] ?? "auto");
      sheet.style.width = points(layout.sheet.width);
      sheet.style.setProperty("--sheet-height", points(layout.sheet.height));
      return sheet;
    }),
  );
  // A CSP recusa estilo escrito na página; a folha montada por script não passa por ela.
  const style = new CSSStyleSheet();
  style.replaceSync(css);
  // O título é o nome do trabalho na fila da impressora e o do arquivo em "Salvar como PDF".
  const title = document.title;
  const jobName = name.replace(/\.pdf$/i, "");
  document.title = jobName;
  document.adoptedStyleSheets.push(style);
  document.body.append(container);
  let timer = 0;
  const hold = (): void => window.clearTimeout(timer);
  const releaseSoon = (): void => {
    hold();
    timer = window.setTimeout(release, RELEASE_DELAY_MS);
  };
  const release = (): void => {
    hold();
    window.removeEventListener("beforeprint", hold);
    window.removeEventListener("afterprint", releaseSoon);
    for (const image of images) URL.revokeObjectURL(image.src);
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== style);
    container.remove();
    // Quem trocou de aba nesse meio-tempo já tem o título certo.
    if (document.title === jobName) document.title = title;
    releaseSheets = null;
  };
  releaseSheets = release;
  await Promise.all(images.map(loaded));
  window.addEventListener("beforeprint", hold);
  window.addEventListener("afterprint", releaseSoon);
  window.print();
}

/** Só espera a imagem chegar: decodificar todas de uma vez poria o trabalho inteiro na memória. */
function loaded(image: HTMLImageElement): Promise<void> {
  return new Promise((resolve, reject) => {
    if (image.complete) resolve();
    image.addEventListener("load", () => resolve());
    image.addEventListener("error", () => reject(new Error("a prepared page did not load")));
  });
}
