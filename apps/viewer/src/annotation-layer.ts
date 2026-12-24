// A camada de anotações do pdf.js — campos, links e comentários — com o que este app pede dela.

import * as pdfjsLib from "pdfjs-dist";

type LayerOptions = ConstructorParameters<typeof pdfjsLib.AnnotationLayer>[0];
type RenderOptions = Parameters<pdfjsLib.AnnotationLayer["render"]>[0];

export class AnnotationLayer extends pdfjsLib.AnnotationLayer {
  private readonly storage: pdfjsLib.PDFDocumentProxy["annotationStorage"];

  constructor(options: LayerOptions) {
    super(options);
    this.storage = options.annotationStorage;
  }

  override render(options: RenderOptions): Promise<void> {
    return this.unmodified(() => super.render(options));
  }

  /**
   * Ao desenhar um botão de opção marcado, o pdf.js registra os outros do grupo como
   * desmarcados: guarda o que o arquivo já diz, e isso não é alteração de ninguém. Os campos
   * são desenhados de uma vez só, antes de `draw` devolver: nenhum gesto entra no meio.
   */
  private unmodified<T>(draw: () => T): T {
    const { storage } = this;
    const { onSetModified } = storage;
    let marked = false;
    Object.assign(storage, {
      onSetModified: () => {
        marked = true;
      },
    });
    try {
      return draw();
    } finally {
      Object.assign(storage, { onSetModified });
      // O aviso é um só até ser limpo: gasto aqui, faltaria à primeira alteração de verdade.
      if (marked) storage.resetModified();
    }
  }
}
