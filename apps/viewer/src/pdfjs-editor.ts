// O editor de anotações do pdf.js, no que o app usa dele. Os tipos que o pacote publica não
// descrevem nem os editores nem o que eles guardam; estes são os lidos no código da versão
// fixada no `package.json`, e os testes de interface os exercitam.

/** Uma anotação carregada para edição: criada agora ou lida do arquivo. */
export interface Editor {
  readonly id: string;
  /** O da anotação no arquivo; na criada agora, o próprio `id`. */
  readonly uid: string;
  /** Um dos valores de `AnnotationEditorType`. */
  readonly mode: number;
  readonly pageIndex: number;
  /** `null` na anotação criada agora. */
  readonly annotationElementId: string | null;
  readonly deleted: boolean;
  readonly isSelected: boolean;
  readonly parent: EditorLayer | null;
  readonly div: HTMLElement | null;
  /** Só o texto, o desenho e o realce têm cor. */
  readonly color?: string;
  /** Como a anotação lida do arquivo veio dele. */
  readonly _initialData?: SerializedEditor | null;
  get comment(): { text: string | null } | null;
  set comment(text: string);
  isEmpty(): boolean;
  /** Se a pessoa está escrevendo nela. */
  isInEditMode(): boolean;
  /** Põe a anotação, daqui a pouco, na ordem de leitura da página. */
  moveInDOM(): void;
  /** O que vai para o arquivo; `null` na anotação que está como veio dele. */
  serialize(isForCopying?: boolean, context?: object | null): SerializedEditor | null;
  getPDFRect(): [number, number, number, number];
  enterInEditMode(): void;
  /** Monta a barra que o pdf.js dá à anotação selecionada, se ela ainda não a tem. */
  addEditToolbar(): Promise<unknown>;
  disableEditing(): void;
  disable(): void;
  translateInPage(x: number, y: number): void;
  translationDone(): void;
}

export interface SerializedEditor {
  readonly quadPoints?: ArrayLike<number> | null;
  /** O que está escrito na caixa de texto. */
  readonly value?: string;
}

/** A camada em que os editores de uma página ficam. */
export interface EditorLayer {
  readonly div: HTMLElement;
  readonly pageIndex: number;
  deserialize(data: Record<string, unknown>): Promise<Editor | null>;
  addOrRebuild(editor: Editor): void;
  commitOrRemove(): boolean;
  /** Tira a camada do modo de anotar. */
  disable(): void;
  moveEditorInDOM(editor: Editor): void;
}

/** Um passo do desfazer. */
export interface EditorCommand {
  cmd(): void;
  undo(): void;
  /** Se `cmd` ainda está por fazer. */
  mustExec: boolean;
  /** Com `overwriteIfSameType`, o comando toma o lugar do anterior do mesmo tipo. */
  type?: number;
  overwriteIfSameType?: boolean;
}

/** Uma das classes de editor, com o que ela põe no próximo. */
export interface EditorType {
  readonly _editorType: number;
  readonly _defaultDrawingOptions?: { _viewParameters?: object } | null;
}

/** Quem cuida de todos os editores de um documento. */
export interface EditorManager {
  /** O zoom e a rotação da vista. */
  readonly viewParameters: object;
  readonly hasSelection: boolean;
  readonly firstSelectedEditor: Editor | undefined;
  readonly imageManager: {
    getFromBlob(
      key: string,
      blob: Promise<Blob>,
    ): Promise<{ id: string; bitmap: ImageBitmap } | null>;
  };
  getEditors(pageIndex: number): Iterable<Editor>;
  addLayer(layer: EditorLayer): void;
  /** O fim do que se ouve até `controller` ou o documento se fecharem. */
  combinedSignal(controller: AbortController): AbortSignal;
  getLayer(pageIndex: number): EditorLayer | undefined;
  isDeletedAnnotationElement(id: string): boolean;
  setSelected(editor: Editor): void;
  unselectAll(): void;
  /** Termina a edição em curso, ou desiste dela se está vazia. */
  commitOrRemove(): void;
  delete(): void;
  undo(): void;
  redo(): void;
  addCommands(command: EditorCommand): void;
  addToAnnotationStorage(editor: Editor): void;
  /** Muda o que está selecionado ou, sem seleção, o padrão dos próximos. */
  updateParams(type: number, value: unknown): void;
  setCurrentDrawingSession(layer: EditorLayer | null): void;
  registerEditorTypes(types: readonly EditorType[]): void;
  addEditListeners(): void;
  removeEditListeners(): void;
  setEditingState(isEditing: boolean): void;
  keydown(event: KeyboardEvent): void;
  copy(event: ClipboardEvent): void;
  cut(event: ClipboardEvent): void;
  paste(event: ClipboardEvent): Promise<void>;
}

/** Uma anotação do arquivo que o pdf.js sabe editar, antes de ser carregada para isso. */
export interface EditableElement {
  readonly annotationEditorType: number;
  readonly data: {
    readonly id: string;
    readonly rect: [number, number, number, number];
    readonly quadPoints?: ArrayLike<number> | null;
    readonly color?: ArrayLike<number> | null;
    readonly contentsObj?: { readonly str: string } | null;
  };
}

/** Uma página do visualizador. */
export interface PageView {
  readonly div: HTMLElement;
  readonly viewport: {
    readonly width: number;
    readonly height: number;
    readonly scale: number;
    /** A rotação da página somada à da vista. */
    readonly rotation: number;
    convertToPdfPoint(x: number, y: number): [number, number];
  };
  readonly annotationLayer: {
    readonly annotationLayer: { getEditableAnnotations(): Iterable<EditableElement> } | null;
  } | null;
}
