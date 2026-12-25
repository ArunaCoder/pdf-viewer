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
  /** O que o campo guarda no arquivo; numa lista, os valores escolhidos. */
  fieldValue?: unknown;
  /** Numa lista que se abre. */
  combo?: boolean;
  options?: ReadonlyArray<{ exportValue: unknown; displayValue: unknown }>;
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

/**
 * As opções de uma lista com o que está escolhido nela, também quando não é uma delas: o arquivo e
 * o papel o mostram, e a lista ficaria em branco.
 */
function withChosen(
  options: NonNullable<AnnotationData["options"]>,
  value: unknown,
): NonNullable<AnnotationData["options"]> {
  const [chosen] = [value].flat();
  const isOption = options.some(({ exportValue }) => exportValue === chosen);
  if (typeof chosen !== "string" || chosen === "" || isOption) return options;
  return [...options, { exportValue: chosen, displayValue: chosen }];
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

  /** Como o campo está agora, com o que a pessoa ou os cálculos já mudaram nele. */
  private current(data: AnnotationData): AnnotationData {
    const stored = this.storage.getRawValue(data.id) as { value?: unknown } | undefined;
    return {
      ...data,
      // No campo que já mudou, a página redesenhada mostraria o que o arquivo desenha nele.
      ...(data.textContent && stored !== undefined ? { textContent: null } : {}),
      ...(data.combo && data.options
        ? { options: withChosen(data.options, stored ? stored.value : data.fieldValue) }
        : {}),
    };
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
