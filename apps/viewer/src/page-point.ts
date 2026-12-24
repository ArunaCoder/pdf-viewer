// Um ponto do documento: a que ponto leva um destino do PDF, e onde ele está na tela.

import type { PDFDocumentProxy, PDFViewer } from "./pdfjs";

/** Um ponto na régua do PDF; sem `top`, o alto da página. */
export interface PagePoint {
  readonly page: number;
  readonly left: number | null;
  readonly top: number | null;
}

/** A altura do ponto na área de leitura: 0 no alto dela, 1 embaixo; infinita fora da tela. */
export function heightInArea(
  container: HTMLElement,
  viewer: PDFViewer,
  { page, left, top }: PagePoint,
): number {
  const view = viewer.getPageView(page - 1);
  const div: HTMLElement | undefined = view?.div;
  // De uma página por vez, só a que se lê está na tela.
  if (!div?.isConnected) return Number.POSITIVE_INFINITY;
  const down: number = top === null ? 0 : view.viewport.convertToViewportPoint(left ?? 0, top)[1];
  const area = container.getBoundingClientRect();
  return (div.getBoundingClientRect().top + div.clientTop + down - area.top) / area.height;
}

/** O ponto a que `dest` leva: um destino com nome ou a lista `[página, tipo, …medidas]`. */
export async function pointOf(pdf: PDFDocumentProxy, dest: unknown): Promise<PagePoint | null> {
  const explicit = typeof dest === "string" ? await pdf.getDestination(dest) : dest;
  if (!Array.isArray(explicit)) return null;
  const [target, kind, ...measures] = explicit as unknown[];
  const page = await pageOf(pdf, target);
  if (page === null) return null;
  const at = (index: number): number | null => {
    const value = measures[index];
    return typeof value === "number" ? value : null;
  };
  switch ((kind as { name?: unknown } | undefined)?.name) {
    case "XYZ":
      return { page, left: at(0), top: at(1) };
    case "FitH":
    case "FitBH":
      return { page, left: null, top: at(0) };
    case "FitR":
      return { page, left: at(0), top: at(3) };
    default:
      return { page, left: null, top: null };
  }
}

async function pageOf(pdf: PDFDocumentProxy, target: unknown): Promise<number | null> {
  if (typeof target === "number") return target + 1;
  if (typeof target !== "object" || target === null) return null;
  const ref = target as Parameters<PDFDocumentProxy["getPageIndex"]>[0];
  return pdf.cachedPageNumber(ref) ?? (await pdf.getPageIndex(ref)) + 1;
}
