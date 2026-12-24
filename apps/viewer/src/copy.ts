// A cópia do documento inteiro, pelo Ctrl+C ou pelo menu.
//
// Cada `PDFViewer` escuta o `copy` da janela e responde se a seleção contém o marcador oculto
// dele, que "Selecionar tudo" inclui (`select-all.ts`). Se a seleção passa por mais de uma aba,
// respondem todas, e a área de transferência fica com o texto de qualquer uma. Aqui, antes
// delas, a aba ativa responde sozinha, mostra a espera e avisa quando não há texto.

import { allText, type TextSource } from "./document-text";
import { pdfjsLib } from "./pdfjs";
import { toast } from "./ui";

const MARKER = "#hiddenCopyElement";

export interface CopySource {
  /** A área do documento, com o marcador e as páginas dentro. */
  readonly root: HTMLElement;
  /** Copia o texto do documento inteiro, inclusive o das páginas ainda não desenhadas. */
  copyAll(): Promise<void>;
}

/** Faz o Ctrl+C valer só para o documento que `active` devolve. */
export function limitCopyTo(active: () => CopySource | null): void {
  document.addEventListener(
    "copy",
    (event) => {
      const selection = document.getSelection();
      if (!selection) return;
      const markers = [...document.querySelectorAll(MARKER)];
      if (!markers.some((marker) => selection.containsNode(marker))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const source = active();
      const pages = source?.root.querySelector(".pdfViewer");
      if (source && pages && selection.containsNode(pages)) {
        void source.copyAll();
      } else {
        event.clipboardData?.setData("text/plain", pdfjsLib.normalizeUnicode(selection.toString()));
      }
    },
    { capture: true },
  );
}

/**
 * Copia o texto do documento inteiro. Em documento longo leva alguns segundos: enquanto isso
 * `root` mostra a espera, e o Esc desiste.
 */
export async function copyDocumentText(source: TextSource, root: HTMLElement): Promise<void> {
  if (root.classList.contains("copying")) return;
  root.classList.add("copying");
  const abort = new AbortController();
  const cancel = (event: KeyboardEvent): void => {
    if (event.key === "Escape") abort.abort();
  };
  window.addEventListener("keydown", cancel, { capture: true, signal: abort.signal });
  let empty = false;
  const text = allText(source, abort.signal).then((all) => {
    empty = all.trim() === "";
    // A recusa deixa a área de transferência como estava.
    if (empty) throw new Error("nothing to copy");
    return all;
  });
  try {
    // Pedida agora, com o texto a caminho: o navegador só aceita a cópia logo após a tecla.
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": text })]);
    toast("success", "Texto do documento copiado.");
  } catch {
    if (empty) toast("info", "Este documento não tem texto para copiar.");
    else if (!abort.signal.aborted && root.isConnected) {
      toast("error", "Não foi possível copiar o texto do documento.");
    }
  } finally {
    abort.abort();
    root.classList.remove("copying");
  }
}
