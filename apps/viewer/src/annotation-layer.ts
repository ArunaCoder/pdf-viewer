// A camada de anotações do pdf.js — campos, links e comentários — com o que este app pede dela.

import * as pdfjsLib from "pdfjs-dist";

import { commentIcon, withLocalZone } from "./annotation-data";

type LayerOptions = ConstructorParameters<typeof pdfjsLib.AnnotationLayer>[0];
type RenderOptions = Parameters<pdfjsLib.AnnotationLayer["render"]>[0];

interface AnnotationData {
  annotationType: number;
  name?: unknown;
  creationDate?: unknown;
  modificationDate?: unknown;
}

function presentable(data: AnnotationData): AnnotationData {
  const { TEXT } = pdfjsLib.AnnotationType;
  const zoned = (date: unknown): unknown => (typeof date === "string" ? withLocalZone(date) : date);
  return {
    ...data,
    creationDate: zoned(data.creationDate),
    modificationDate: zoned(data.modificationDate),
    ...(data.annotationType === TEXT ? { name: commentIcon(String(data.name)) } : {}),
  };
}

export class AnnotationLayer extends pdfjsLib.AnnotationLayer {
  private readonly storage: pdfjsLib.PDFDocumentProxy["annotationStorage"];

  constructor(options: LayerOptions) {
    super(options);
    this.storage = options.annotationStorage;
  }

  override render(options: RenderOptions): Promise<void> {
    const annotations = (options.annotations as AnnotationData[]).map(presentable);
    return this.unmodified(() => super.render({ ...options, annotations }));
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
