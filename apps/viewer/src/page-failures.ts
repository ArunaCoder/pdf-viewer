// A página que não se consegue ler ou desenhar diz isso no lugar dela. Sem isto o pdf.js só o
// registra no console, e fica uma folha em branco, igual a uma página vazia do documento.

import type { EventBus, PDFDocumentProxy, PDFViewer } from "./pdfjs";

const MESSAGE = "Não foi possível mostrar esta página: ela está danificada ou falta no arquivo.";

/** Passa a acompanhar as páginas de `pdf`; antes de o visualizador começar a pedi-las. */
export function watchPageFailures(pdf: PDFDocumentProxy, viewer: PDFViewer, bus: EventBus): void {
  const failed = new Set<number>();
  // O texto vai num atributo, que o estilo mostra: o que se põe dentro da página, o pdf.js
  // tira a cada mudança de zoom.
  const show = (page: number): void => {
    const div: HTMLElement | undefined = viewer.getPageView(page - 1)?.div;
    if (!div) return;
    if (failed.has(page)) {
      div.dataset.failure = MESSAGE;
      div.setAttribute("aria-description", MESSAGE);
    } else if (div.dataset.failure !== undefined) {
      delete div.dataset.failure;
      div.removeAttribute("aria-description");
    }
  };
  const load = pdf.getPage.bind(pdf);
  pdf.getPage = (page) => {
    const loading = load(page);
    loading.catch(() => {
      failed.add(page);
      show(page);
    });
    return loading;
  };
  // A miniatura pode ter pedido a página antes de o visualizador ter onde mostrar a falha.
  bus.on("pagesinit", () => {
    for (const page of failed) show(page);
  });
  bus.on("pagerendered", ({ pageNumber, error }: { pageNumber: number; error: unknown }) => {
    if (error) failed.add(pageNumber);
    else failed.delete(pageNumber);
    show(pageNumber);
  });
}
