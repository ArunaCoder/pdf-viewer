// Como o documento pede para ser visto quando abre. Ele é entrada de fora: escolhe o que aparece
// primeiro, e só isso. O que mais ele peça ao abrir — imprimir, tela cheia, seguir um link,
// rodar um script — fica sem efeito.

import { pointOf } from "./page-point";
import { type PDFDocumentProxy, viewerLib } from "./pdfjs";

export interface OpeningWishes {
  /** A disposição lado a lado, se ele pede uma. */
  spreadMode: number | null;
  /** A página em que começar, se não é a primeira. */
  page: number | null;
}

/** O documento já lido não pede mais nada: vale como a pessoa o deixou. */
export const NO_WISHES: OpeningWishes = { spreadMode: null, page: null };

const { SpreadMode } = viewerLib;

/** Os pedidos de páginas lado a lado. Os outros não dizem mais do que o modo padrão já faz. */
const SPREADS = new Map([
  ["TwoColumnLeft", SpreadMode.ODD],
  ["TwoPageLeft", SpreadMode.ODD],
  ["TwoColumnRight", SpreadMode.EVEN],
  ["TwoPageRight", SpreadMode.EVEN],
]);

/** O que o documento pede; o pedido que não se consegue ler é como se não existisse. */
export async function openingWishes(pdf: PDFDocumentProxy): Promise<OpeningWishes> {
  const [layout, page] = await Promise.all([
    pdf.getPageLayout().catch(() => ""),
    startingPage(pdf).catch(() => null),
  ]);
  return { spreadMode: SPREADS.get(layout) ?? null, page };
}

async function startingPage(pdf: PDFDocumentProxy): Promise<number | null> {
  const asked = await pdf.getOpenAction();
  const page = (await pointOf(pdf, asked?.get("dest")))?.page;
  return page !== undefined && Number.isInteger(page) && page > 1 && page <= pdf.numPages
    ? page
    : null;
}
