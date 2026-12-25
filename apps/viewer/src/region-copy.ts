// Uma região das páginas como imagem. Ela é desenhada de novo pelo pdf.js, e não fotografada da
// tela: sai mais nítida, sem a seleção e a busca por cima, e com o que foi preenchido e anotado.

import { copyWarning } from "./copy";
import { el } from "./dom";
import { type PDFDocumentProxy, type PDFViewer, pdfjsLib } from "./pdfjs";
import { toast, withProgress } from "./ui";

/** Nitidez mínima da imagem, em pontos por polegada: a letra miúda do papel ainda se lê. */
const MIN_DPI = 200;

/** A maior imagem que se faz, em pixels: uma página A4 a 600 pontos por polegada. */
const MAX_PIXELS = 35_000_000;

/** A parte da região que cai numa página, em pixels da janela. */
interface Slice {
  page: number;
  /** A página inteira, como está na tela. */
  sheet: DOMRect;
  part: DOMRect;
}

/** Quantos pixels da imagem cada pixel da tela vira, para `width` por `height` da tela. */
export function regionRatio(
  { width, height }: { width: number; height: number },
  /** Quantos pixels da tela tem uma polegada do papel. */
  pixelsPerInch: number,
  deviceRatio: number,
): number {
  const wanted = Math.max(MIN_DPI / pixelsPerInch, deviceRatio);
  return Math.min(wanted, Math.sqrt(MAX_PIXELS / (width * height)));
}

/** O que há em comum entre dois retângulos; `null` se eles não se tocam. */
export function intersection(a: DOMRect, b: DOMRect): DOMRect | null {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const width = Math.min(a.right, b.right) - left;
  const height = Math.min(a.bottom, b.bottom) - top;
  return width > 0 && height > 0 ? new DOMRect(left, top, width, height) : null;
}

/** O menor retângulo que contém todos. */
function union(boxes: readonly DOMRect[]): DOMRect {
  const left = Math.min(...boxes.map((box) => box.left));
  const top = Math.min(...boxes.map((box) => box.top));
  const right = Math.max(...boxes.map((box) => box.right));
  const bottom = Math.max(...boxes.map((box) => box.bottom));
  return new DOMRect(left, top, right - left, bottom - top);
}

function slicesOf(container: HTMLElement, area: DOMRect): Slice[] {
  return [...container.querySelectorAll<HTMLElement>(".page[data-page-number]")].flatMap((node) => {
    const sheet = node.getBoundingClientRect();
    const part = intersection(sheet, area);
    return part ? [{ page: Number(node.dataset.pageNumber), sheet, part }] : [];
  });
}

/** Copia como imagem o que há em `area`, um retângulo da janela. */
export async function copyRegion(
  pdf: PDFDocumentProxy,
  viewer: PDFViewer,
  area: DOMRect,
): Promise<void> {
  // Antes de qualquer espera: a página pode rolar enquanto se desenha.
  const slices = slicesOf(viewer.container, area);
  if (slices.length === 0) {
    toast("info", "Não há página na região escolhida.");
    return;
  }
  const { pagesRotation, currentScale } = viewer;
  const copy = async (): Promise<void> => {
    const image = draw(pdf, slices, pagesRotation, currentScale);
    try {
      // Pedida já, com a imagem a caminho: o navegador só aceita a cópia logo depois do gesto.
      const copied = navigator.clipboard.write([new ClipboardItem({ "image/png": image })]);
      await withProgress("Copiando a região…", copied);
      toast("success", `Região copiada como imagem.${await copyWarning(pdf)}`);
    } catch {
      toast("error", "Não foi possível copiar a região.");
    }
  };
  if (navigator.userActivation.isActive) await copy();
  // O gesto que o navegador conta é o começo do arrasto: num demorado, ele já passou.
  else toast("info", "A região está marcada.", { label: "Copiar", run: () => void copy() });
}

async function draw(
  pdf: PDFDocumentProxy,
  slices: readonly Slice[],
  rotation: number,
  scale: number,
): Promise<Blob> {
  const whole = union(slices.map(({ part }) => part));
  const cssInch = pdfjsLib.PixelsPerInch.CSS * scale;
  const ratio = regionRatio(whole, cssInch, window.devicePixelRatio);
  const canvas = canvasOf(whole, ratio);
  const piece = el("canvas");
  try {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no 2d context");
    // Entre uma página e outra fica branco, como o papel.
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    for (const { page: number, sheet, part } of slices) {
      const page = await pdf.getPage(number);
      const turned = (page.rotate + rotation) % 360;
      const { width } = page.getViewport({ scale: 1, rotation: turned });
      const viewport = page.getViewport({
        scale: (sheet.width / width) * ratio,
        rotation: turned,
        offsetX: (sheet.left - part.left) * ratio,
        offsetY: (sheet.top - part.top) * ratio,
      });
      resize(piece, part, ratio);
      await page.render({
        canvas: piece,
        viewport,
        annotationMode: pdfjsLib.AnnotationMode.ENABLE_STORAGE,
      }).promise;
      context.drawImage(piece, (part.left - whole.left) * ratio, (part.top - whole.top) * ratio);
    }
    return await pngOf(canvas);
  } finally {
    // Os canvas grandes não esperam o coletor de lixo.
    for (const used of [canvas, piece]) {
      used.width = 0;
      used.height = 0;
    }
  }
}

function canvasOf(box: DOMRect, ratio: number): HTMLCanvasElement {
  const canvas = el("canvas");
  resize(canvas, box, ratio);
  return canvas;
}

function resize(canvas: HTMLCanvasElement, box: DOMRect, ratio: number): void {
  canvas.width = Math.max(1, Math.round(box.width * ratio));
  canvas.height = Math.max(1, Math.round(box.height * ratio));
}

function pngOf(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("the region was not encoded"));
    }, "image/png");
  });
}
