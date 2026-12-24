// As camadas do pdf.js para o que está preso à página — campos, links, comentários — e para o que
// se anota nela, com o que este app pede delas.

import { error as logError } from "@tauri-apps/plugin-log";
import * as pdfjsLib from "pdfjs-dist";

import { commentIcon, DEFAULT_COLORS, withLocalZone } from "./annotation-data";

type LayerOptions = ConstructorParameters<typeof pdfjsLib.AnnotationLayer>[0];
type RenderOptions = Parameters<pdfjsLib.AnnotationLayer["render"]>[0];

interface AnnotationData {
  id: string;
  textContent?: string[] | null;
  annotationType: number;
  name?: unknown;
  creationDate?: unknown;
  modificationDate?: unknown;
  color?: unknown;
  isEditable?: boolean;
  quadPoints?: ArrayLike<number> | null;
  inkLists?: unknown[];
}

/**
 * Sem cor declarada, o pdf.js desenha a anotação na cor padrão, mas não consegue abri-la para
 * editar; e sem os pontos que dizem a forma dela, não há o que editar.
 */
function editable(
  { color, isEditable }: AnnotationData,
  defaultColor: readonly number[],
  shape: ArrayLike<unknown> | null | undefined,
): Partial<AnnotationData> {
  return {
    color: color ?? defaultColor,
    isEditable: isEditable === true && shape !== null && shape !== undefined && shape.length > 0,
  };
}

function presentable(data: AnnotationData): AnnotationData {
  const { TEXT, HIGHLIGHT, INK } = pdfjsLib.AnnotationType;
  const zoned = (date: unknown): unknown => (typeof date === "string" ? withLocalZone(date) : date);
  return {
    ...data,
    creationDate: zoned(data.creationDate),
    modificationDate: zoned(data.modificationDate),
    ...(data.annotationType === TEXT ? { name: commentIcon(String(data.name)) } : {}),
    ...(data.annotationType === HIGHLIGHT
      ? editable(data, DEFAULT_COLORS.highlight, data.quadPoints)
      : {}),
    ...(data.annotationType === INK ? editable(data, DEFAULT_COLORS.ink, data.inkLists) : {}),
  };
}

export class AnnotationLayer extends pdfjsLib.AnnotationLayer {
  private readonly storage: pdfjsLib.PDFDocumentProxy["annotationStorage"];

  constructor(options: LayerOptions) {
    super(options);
    this.storage = options.annotationStorage;
  }

  override render(options: RenderOptions): Promise<void> {
    const annotations = (options.annotations as AnnotationData[])
      .map(presentable)
      .map((data) => this.current(data));
    return this.unmodified(() => super.render({ ...options, annotations }));
  }

  /**
   * O campo que a pessoa já mudou, sem o texto que o arquivo desenha nele: a página redesenhada
   * o mostraria no lugar do que ela escreveu.
   */
  private current(data: AnnotationData): AnnotationData {
    return data.textContent && this.storage.has(data.id) ? { ...data, textContent: null } : data;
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

export class AnnotationEditorLayer extends pdfjsLib.AnnotationEditorLayer {
  /**
   * A anotação malformada, que o pdf.js não consegue abrir para editar, fica como está: sem isto,
   * o erro nela deixaria o documento inteiro sem poder ser anotado.
   */
  override async deserialize(
    data: object,
  ): ReturnType<pdfjsLib.AnnotationEditorLayer["deserialize"]> {
    try {
      return await super.deserialize(data);
    } catch (error) {
      void logError(`could not open an annotation for editing: ${String(error)}`);
      return null;
    }
  }
}
