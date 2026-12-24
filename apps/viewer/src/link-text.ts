// O texto que um link do documento cobre. O link do PDF é um retângulo sobre a página, sem
// texto próprio: quem sabe o que está embaixo dele é o pdf.js.

import type { PDFDocumentProxy } from "./pdfjs";

/** O que se lê na página onde `link` está; vazio quando não há texto ali. */
export async function linkText(pdf: PDFDocumentProxy, link: Element): Promise<string> {
  const page = Number(link.closest<HTMLElement>("[data-page-number]")?.dataset.pageNumber);
  const id = link.getAttribute("data-element-id");
  if (!Number.isInteger(page) || id === null) return "";
  try {
    const annotations: Array<{ id?: string; overlaidText?: string }> = await (
      await pdf.getPage(page)
    ).getAnnotations();
    return annotations.find((annotation) => annotation.id === id)?.overlaidText ?? "";
  } catch {
    // Sem o texto não há com que comparar o endereço, e a pergunta mostra o destino do mesmo jeito.
    return "";
  }
}
