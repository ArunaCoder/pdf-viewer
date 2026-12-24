// A cópia do documento inteiro, pelo Ctrl+C ou pelo menu.
//
// Cada `PDFViewer` escuta o `copy` da janela e responde se a seleção contém o marcador oculto
// dele, que "Selecionar tudo" inclui (`select-all.ts`). Se a seleção passa por mais de uma aba,
// respondem todas, e a área de transferência fica com o texto de qualquer uma. Aqui, antes
// delas, a aba ativa responde sozinha, mostra a espera e avisa quando não há texto.

import { allText, type TextSource } from "./document-text";
import { type PDFDocumentProxy, pdfjsLib } from "./pdfjs";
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

/** O texto do documento inteiro, a caminho. */
export interface Reading {
  /** Falha se a pessoa desistiu, ou se uma página não se leu. */
  text: Promise<string>;
  /** Se a pessoa desistiu. */
  signal: AbortSignal;
  end(): void;
}

/**
 * Lê o texto do documento inteiro, com `pageBreak` entre as páginas. Em documento longo leva
 * alguns segundos: até `end`, `root` mostra a espera, e o Esc desiste. Devolve `null` se já há
 * uma leitura em curso.
 */
export function readDocument(
  source: TextSource,
  root: HTMLElement,
  pageBreak?: string,
): Reading | null {
  if (root.classList.contains("copying")) return null;
  root.classList.add("copying");
  const abort = new AbortController();
  const { signal } = abort;
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape") return;
      // Só desiste da leitura: não sai também da tela cheia.
      event.preventDefault();
      abort.abort();
    },
    { capture: true, signal },
  );
  return {
    text: allText(source, signal, pageBreak),
    signal,
    end: () => {
      abort.abort();
      root.classList.remove("copying");
    },
  };
}

/** Copia o texto do documento inteiro. */
export async function copyDocumentText(source: PDFDocumentProxy, root: HTMLElement): Promise<void> {
  const reading = readDocument(source, root);
  if (!reading) return;
  let empty = false;
  const text = reading.text.then((all) => {
    empty = all.trim() === "";
    // A recusa deixa a área de transferência como estava.
    if (empty) throw new Error("nothing to copy");
    return all;
  });
  try {
    // Pedida agora, com o texto a caminho: o navegador só aceita a cópia logo após a tecla.
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": text })]);
    toast("success", `Texto do documento copiado.${await copyWarning(source)}`);
  } catch {
    if (empty) toast("info", "Este documento não tem texto para copiar.");
    else if (!reading.signal.aborted && root.isConnected) {
      toast("error", "Não foi possível copiar o texto do documento.");
    }
  } finally {
    reading.end();
  }
}

/** O que se diz a quem leva o conteúdo de um documento cujo autor não queria que ele saísse;
 * vazio quando o autor não o restringe. Copiar continua sendo escolha da pessoa. */
export async function copyWarning(pdf: Pick<PDFDocumentProxy, "getPermissions">): Promise<string> {
  const allowed = await pdf.getPermissions().catch(() => null);
  return allowed === null || allowed.has(pdfjsLib.PermissionFlag.COPY)
    ? ""
    : " O autor do documento pediu que o conteúdo não seja copiado.";
}
