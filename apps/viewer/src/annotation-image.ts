// A imagem a caminho da página: o tamanho com que entra no arquivo e o lugar em que aparece.

import { imageSize, normalized, type PageRect } from "./annotation-boxes";
import type { PageView } from "./pdfjs-editor";

/** O lado maior, em pixels, com que uma imagem entra no arquivo: uma folha A4 a 300 dpi. */
const MAX_SIDE = 3508;

export interface FittedImage {
  blob: Blob;
  width: number;
  height: number;
}

/**
 * A imagem do tamanho que o papel aproveita. A foto do celular tem o triplo disso, e entraria
 * inteira no arquivo.
 */
export async function fittedImage(file: Blob): Promise<FittedImage> {
  const original = await createImageBitmap(file);
  const { width, height } = original;
  const scale = MAX_SIDE / Math.max(width, height);
  if (scale >= 1) {
    original.close();
    return { blob: file, width, height };
  }
  const canvas = new OffscreenCanvas(Math.round(width * scale), Math.round(height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no 2d context to resize the image");
  context.imageSmoothingQuality = "high";
  context.drawImage(original, 0, 0, canvas.width, canvas.height);
  original.close();
  const blob = await canvas.convertToBlob({ type: "image/png" });
  return { blob, width: canvas.width, height: canvas.height };
}

/** O lugar da imagem: em pé para quem lê, no centro da parte da página que está à vista. */
export function visiblePlace(
  { div, viewport }: PageView,
  container: HTMLElement,
  image: { width: number; height: number },
): { rect: PageRect; rotation: number } {
  const sheet = (div.querySelector(".canvasWrapper") ?? div).getBoundingClientRect();
  const area = container.getBoundingClientRect();
  const { scale } = viewport;
  const size = imageSize(image, {
    width: viewport.width / scale,
    height: viewport.height / scale,
  });
  const half = { x: (size.width * scale) / 2, y: (size.height * scale) / 2 };
  const x = middle([sheet.left, sheet.right], [area.left, area.right], half.x);
  const y = middle([sheet.top, sheet.bottom], [area.top, area.bottom], half.y);
  const from = viewport.convertToPdfPoint(x - half.x, y - half.y);
  const to = viewport.convertToPdfPoint(x + half.x, y + half.y);
  return { rect: normalized([...from, ...to]), rotation: viewport.rotation };
}

type Span = readonly [start: number, end: number];

/** O meio do que se vê da folha, contado do começo dela, sem que `half` passe da borda. */
function middle(sheet: Span, area: Span, half: number): number {
  const center = (Math.max(sheet[0], area[0]) + Math.min(sheet[1], area[1])) / 2 - sheet[0];
  return Math.max(half, Math.min(center, sheet[1] - sheet[0] - half));
}
