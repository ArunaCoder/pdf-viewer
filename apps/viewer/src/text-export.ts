// O texto do documento num arquivo à parte. Quem escolhe o lugar é a pessoa, no seletor do
// sistema, e quem grava é o Rust.

import { copyWarning, readDocument } from "./copy";
import { exportText, toFailure } from "./ipc";
import type { PDFDocumentProxy } from "./pdfjs";
import { savedToast } from "./saved-notice";
import { toast, withProgress } from "./ui";

/** Uma linha em branco separa as páginas. */
const PAGE_BREAK = "\n\n";

/**
 * O texto como arquivo do Windows: a quebra de linha dele, e a marca de UTF-8 no começo, sem a
 * qual programas antigos trocam os acentos.
 */
export function textFile(text: string): Uint8Array {
  return new TextEncoder().encode(`\ufeff${text.replace(/\r\n?|\n/g, "\r\n")}`);
}

/** Lê o texto do documento inteiro, com a espera à vista em `root`, e o grava. */
export async function exportDocumentText(
  pdf: PDFDocumentProxy,
  documentId: number,
  root: HTMLElement,
): Promise<void> {
  const reading = readDocument(pdf, root, PAGE_BREAK);
  if (!reading) return;
  let text: string;
  try {
    text = await withProgress("Lendo o texto do documento…", reading.text);
  } catch {
    if (!reading.signal.aborted && root.isConnected) {
      toast("error", "Não foi possível ler o texto do documento.");
    }
    return;
  } finally {
    reading.end();
  }
  if (text.trim() === "") {
    toast("info", "Este documento não tem texto para exportar.");
    return;
  }
  try {
    const saved = await exportText(documentId, textFile(text));
    if (saved === null) return;
    const warning = await copyWarning(pdf);
    savedToast("success", `Texto salvo em ${saved.path}.${warning}`, saved.place);
  } catch (error) {
    toast("error", toFailure(error).message);
  }
}
