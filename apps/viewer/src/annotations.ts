// As anotações de um documento: realçar, escrever, desenhar e inserir imagem.
//
// Quem desenha, move e grava cada anotação é o editor do pdf.js. Aqui ficam as regras do app: a
// ferramenta em uso, o que está selecionado, o desfazer, o que conta como alteração por salvar
// e os gestos que valem sem abrir a barra — realçar a seleção, mudar ou apagar pelo menu.

import { bounds, type PageRect, quadPoints } from "./annotation-boxes";
import { explainForbidden } from "./annotation-dialogs";
import { fittedImage, visiblePlace } from "./annotation-image";
import { selectedLines, selectedRange } from "./annotation-selection";
import {
  type AnnotationKind,
  type AnnotationStyle,
  channels,
  chosenStyle,
  keepStyle,
  type StyledKind,
  tryStyle,
  unprintable,
} from "./annotation-style";
import { type AnnotationTarget, annotationAt, KINDS } from "./annotation-target";
import { pickImage, toFailure } from "./ipc";
import { type EventBus, type PDFDocumentProxy, type PDFViewer, pdfjsLib } from "./pdfjs";
import type { Editor, EditorCommand, EditorLayer, EditorManager, EditorType } from "./pdfjs-editor";
import { settings } from "./settings";
import { isTypingTarget } from "./typing-target";
import { hasLayer, toast } from "./ui";

export type AnnotationTool = "select" | "highlight" | "text" | "drawing";

export interface AnnotationState {
  /** A ferramenta em uso; `null` com a barra de anotação fechada. */
  tool: AnnotationTool | null;
  /** O tipo da anotação selecionada. */
  selected: AnnotationKind | null;
  /** De quem são a cor, o tamanho e a opacidade à vista. */
  styled: StyledKind | null;
  style: Readonly<AnnotationStyle>;
  /** O realce selecionado foi feito à mão livre: só ele tem espessura. */
  freeHighlight: boolean;
  canUndo: boolean;
  canRedo: boolean;
  /** A ferramenta escolhida ainda não vale na página, que se prepara para ela. */
  switching: boolean;
  /** A imagem escolhida ainda não chegou à página. */
  inserting: boolean;
  /** `false` quando quem criou o PDF não deixa anotar. */
  allowed: boolean;
}

/** Uma anotação feita ou mudada desde que o documento abriu. */
export interface EditedMark {
  /** O id dela no arquivo; na nova, um que só vale nesta sessão. */
  readonly id: string;
  /** `null` na que veio do arquivo: autor e data continuam os de lá. */
  readonly born: { readonly author: string; readonly date: Date } | null;
  /** A partir de 1. */
  readonly page: number;
  readonly kind: AnnotationKind;
  /**
   * O comentário preso a ela ou, na caixa de texto, o que está escrito. `null` quando o pdf.js não
   * leu o do arquivo, que segue valendo.
   */
  readonly text: string | null;
  readonly color: string | null;
  readonly rect: PageRect;
  readonly quads: ArrayLike<number> | null;
}

export interface AnnotatorHost {
  readonly name: string;
  /** Mudou o estado da barra. */
  changed(): void;
  /** O documento mudou. */
  touched(): void;
  /** Algo foi desfeito: o documento pode ter voltado ao que era. */
  undone(): void;
  /** Faz `work` sem que o que ele põe no `annotationStorage` conte como alteração. */
  quietly(work: () => void): void;
  focusDocument(): void;
}

const { AnnotationEditorType: Mode, AnnotationEditorParamsType: Param } = pdfjsLib;

/**
 * O pdf.js não tem um modo só de selecionar. O dos comentários serve: nele o clique no vazio
 * não cria nada, e as anotações se selecionam, movem e apagam como nos outros.
 */
const MODES: Record<AnnotationTool, number> = {
  select: Mode.POPUP,
  highlight: Mode.HIGHLIGHT,
  text: Mode.FREETEXT,
  drawing: Mode.INK,
};

/** O parâmetro do pdf.js de cada escolha; o que falta não se escolhe. */
const PARAMS: Record<StyledKind, Partial<Record<keyof AnnotationStyle, number>>> = {
  highlight: { color: Param.HIGHLIGHT_COLOR, size: Param.HIGHLIGHT_THICKNESS },
  text: { color: Param.FREETEXT_COLOR, size: Param.FREETEXT_SIZE },
  drawing: { color: Param.INK_COLOR, size: Param.INK_THICKNESS, opacity: Param.INK_OPACITY },
};

/** O passo da seta e o da seta com Ctrl, em pontos da página. */
const STEPS = { small: 1, big: 10 };

const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

export class Annotator {
  readonly state: AnnotationState = {
    tool: null,
    selected: null,
    styled: null,
    style: chosenStyle("highlight"),
    freeHighlight: false,
    canUndo: false,
    canRedo: false,
    switching: false,
    inserting: false,
    allowed: true,
  };
  private manager: EditorManager | null = null;
  private pdf: PDFDocumentProxy | null = null;
  private mode: number = Mode.NONE;
  private lastTool: AnnotationTool = "highlight";
  /** A ordem é do app: o que o pdf.js pedir de volta, por ter ganhado o foco, não vale. */
  private quiet = false;
  /** Os comandos que vão virar um passo só do desfazer. */
  private grouping: EditorCommand[] | null = null;
  /** A camada em que há um desenho em curso, ainda fora do documento. */
  private drawing: EditorLayer | null = null;
  /** O deslocamento por teclado que o próximo toque na seta continua. */
  private move: { editors: Editor[]; x: number; y: number } | null = null;
  /** As mudanças pedidas pelo menu, uma depois da outra. */
  private changing: Promise<void> | null = null;
  private selectedStyle: Partial<AnnotationStyle> = {};
  private readonly warned = new Set<string>();
  /** Quando cada anotação feita agora nasceu, e quem a assina: o nome que valia ali. */
  private readonly births = new WeakMap<Editor, { author: string; date: Date }>();
  private images = 0;
  private ink: EditorType | null = null;

  constructor(
    private readonly bus: EventBus,
    private readonly viewer: PDFViewer,
    private readonly container: HTMLElement,
    private readonly host: AnnotatorHost,
    private readonly signal: AbortSignal,
  ) {
    bus.on("annotationeditoruimanager", ({ uiManager }: { uiManager: EditorManager }) =>
      this.adopt(uiManager),
    );
    bus.on("annotationeditorlayerrendered", () => {
      if (this.mode === Mode.NONE) return;
      this.claimInk();
      this.applyStyle();
    });
    bus.on("showannotationeditorui", ({ mode }: { mode: number }) => this.follow(mode, null));
    bus.on("switchannotationeditormode", ({ mode, editId, mustEnterInEditMode }: ModeRequest) =>
      this.follow(mode, editId ?? null, mustEnterInEditMode === true),
    );
    bus.on("editingstateschanged", ({ details }: { details: EditingStates }) => {
      this.state.canUndo = details.hasSomethingToUndo === true;
      this.state.canRedo = details.hasSomethingToRedo === true;
      this.refreshSelection();
    });
    bus.on("annotationeditorparamschanged", ({ details }: { details: [number, unknown][] }) => {
      this.readParams(details);
      this.refreshSelection();
    });
    // Imagem só entra pelo seletor nativo, que confere o arquivo: a arrastada não passa.
    for (const type of ["dragover", "drop"] as const) {
      container.addEventListener(type, (event) => event.stopPropagation(), {
        capture: true,
        signal,
      });
    }
    container.addEventListener("dblclick", ({ clientX, clientY }) => this.open(clientX, clientY), {
      signal,
    });
    // O texto que ainda se digita só entra no documento ao terminar, e fechar a janela antes
    // disso o perderia sem pergunta.
    container.addEventListener(
      "input",
      (event) => {
        if (!(event.target instanceof HTMLElement) || !event.target.isContentEditable) return;
        this.host.touched();
        this.warnUnprintable(event.target.textContent ?? "");
      },
      { signal },
    );
  }

  /** Passa a valer para o documento carregado. */
  async attach(pdf: PDFDocumentProxy): Promise<void> {
    this.pdf = pdf;
    // Sem resposta, vale o de um documento sem restrição: o arquivo já está aberto.
    const permissions = await pdf.getPermissions().catch(() => null);
    this.state.allowed = permissions?.has(pdfjsLib.PermissionFlag.MODIFY_ANNOTATIONS) ?? true;
    this.host.changed();
  }

  // ── A barra ───────────────────────────────────────────────────────────────

  /** Abre a barra na última ferramenta usada, ou a fecha. */
  async toggle(): Promise<void> {
    if (this.state.tool === null) await this.use(this.lastTool);
    else this.close();
  }

  async use(tool: AnnotationTool): Promise<void> {
    if (!this.manager) return;
    if (!this.state.allowed) {
      await explainForbidden(this.host.name);
      return;
    }
    // Quem muda de ferramenta deixa a anotação em que estava: a cor à vista passa a ser a da
    // ferramenta, e não a dela.
    this.commit();
    this.manager.unselectAll();
    this.setTool(tool);
    await this.enter(MODES[tool]);
  }

  /** Termina o que se escrevia ou desenhava e volta à leitura. */
  close(): void {
    if (this.state.tool === null) return;
    this.setTool(null);
    void this.enter(Mode.NONE);
  }

  /**
   * A aba saiu da tela ou voltou a ela. Fora dela, a ferramenta espera: os ouvintes do pdf.js
   * são da janela inteira, e a tecla dada num documento agiria em todos.
   */
  setActive(active: boolean): void {
    const { tool } = this.state;
    if (tool !== null) void this.enter(active ? MODES[tool] : Mode.NONE);
  }

  /**
   * Põe no documento o que ainda se escreve ou desenha e o que ainda está mudando: é preciso
   * antes de salvar, de imprimir e de fechar. `null` quando não sobra nada a esperar.
   */
  finish(): Promise<void> | null {
    if (this.changing) return this.changing.then(() => this.commit());
    this.commit();
    return null;
  }

  private commit(): void {
    this.manager?.commitOrRemove();
    this.drawing?.commitOrRemove();
  }

  private setTool(tool: AnnotationTool | null): void {
    this.state.tool = tool;
    if (tool !== null) this.lastTool = tool;
    this.refreshSelection();
  }

  /** Troca o modo do pdf.js e espera ele valer. */
  private async enter(mode: number, options: { editId?: string; typing?: boolean } = {}) {
    if (this.mode === mode) return;
    this.mode = mode;
    this.move = null;
    this.state.switching = true;
    this.claimInk();
    this.host.changed();
    let reached: number | null;
    do {
      const change = this.modeChange();
      this.viewer.annotationEditorMode = {
        mode,
        editId: options.editId ?? null,
        isFromKeyboard: false,
        mustEnterInEditMode: options.typing ?? false,
        editComment: false,
      };
      reached = await change;
      if (this.mode !== mode || reached === null) return;
      // Pedir a volta com a ida ainda por valer não faz nada no pdf.js, e a ida vale depois.
    } while (reached !== mode);
    this.applyStyle();
    this.state.switching = false;
    this.refreshSelection();
  }

  /** O próximo modo que passar a valer; `null` se o documento se fechar antes. */
  private modeChange(): Promise<number | null> {
    return new Promise((resolve) => {
      const done = ({ mode }: { mode: number }): void => {
        this.bus.off("annotationeditormodechanged", done);
        resolve(mode);
      };
      this.bus.on("annotationeditormodechanged", done);
      this.signal.addEventListener("abort", () => resolve(null), { once: true });
    });
  }

  /**
   * O modo está mudando ou a pessoa escreve na página. Redesenhá-la agora daria o texto por
   * terminado, e o que se digitasse em seguida não entraria nele.
   */
  get isBusy(): boolean {
    const { activeElement } = document;
    return (
      this.state.switching ||
      (activeElement instanceof HTMLElement &&
        activeElement.isContentEditable &&
        this.container.contains(activeElement))
    );
  }

  /** O pdf.js pede outro modo: alguém selecionou ou quer editar uma anotação que já existe. */
  private follow(mode: number, editId: string | null, typing = false): void {
    if (this.quiet || this.mode === Mode.POPUP || mode === this.mode) return;
    if (editId === null) return;
    if (!this.state.allowed) {
      void explainForbidden(this.host.name);
      return;
    }
    this.setTool("select");
    void this.enter(Mode.POPUP, { editId, typing: typing && KINDS.get(mode) === "text" });
  }

  // ── Cor, tamanho e opacidade ──────────────────────────────────────────────

  /** Muda o que está selecionado ou, sem seleção, o que a ferramenta fizer daqui em diante. */
  setStyle(change: Partial<AnnotationStyle>): void {
    const { manager } = this;
    const kind = this.state.styled;
    if (!manager || !kind) return;
    if (!manager.hasSelection) tryStyle(kind, change);
    for (const [name, value] of Object.entries(change) as [keyof AnnotationStyle, unknown][]) {
      const param = PARAMS[kind][name];
      if (param !== undefined) manager.updateParams(param, value);
    }
    this.refreshSelection();
  }

  /** A pessoa parou de mexer na cor ou na régua: o escolhido fica para as próximas vezes. */
  keepStyle(): void {
    if (this.state.styled) keepStyle(this.state.styled);
  }

  /** As escolhas valem para todas as abas, e o pdf.js as guarda por página desenhada. */
  private applyStyle(): void {
    const { manager } = this;
    if (!manager || manager.hasSelection) return;
    const kind = styledBy(this.state.tool);
    if (!kind) return;
    const style = chosenStyle(kind);
    for (const [name, param] of Object.entries(PARAMS[kind]) as [keyof AnnotationStyle, number][]) {
      manager.updateParams(param, style[name]);
    }
  }

  /**
   * O padrão do desenho é um só para a janela, e nasce preso ao zoom do primeiro documento
   * aberto; nos outros, o traço sairia na tela com a espessura errada.
   */
  private claimInk(): void {
    const options = this.ink?._defaultDrawingOptions;
    if (options && this.manager) options._viewParameters = this.manager.viewParameters;
  }

  private readParams(details: [number, unknown][]): void {
    const kind = this.selectedEditor && KINDS.get(this.selectedEditor.mode);
    if (!kind || kind === "image") return;
    for (const [type, value] of details) {
      if (type === Param.HIGHLIGHT_FREE) this.state.freeHighlight = value === true;
      for (const [name, param] of Object.entries(PARAMS[kind])) {
        if (param === type) Object.assign(this.selectedStyle, { [name]: value });
      }
    }
  }

  private get selectedEditor(): Editor | null {
    return (this.manager?.hasSelection && this.manager.firstSelectedEditor) || null;
  }

  private refreshSelection(): void {
    const { state } = this;
    const editor = this.selectedEditor;
    state.selected = (editor && KINDS.get(editor.mode)) ?? null;
    if (!editor) {
      this.selectedStyle = {};
      state.freeHighlight = false;
    }
    state.styled =
      state.selected === null
        ? styledBy(state.tool)
        : state.selected === "image"
          ? null
          : state.selected;
    if (state.styled) state.style = { ...chosenStyle(state.styled), ...this.selectedStyle };
    this.host.changed();
  }

  // ── Desfazer ──────────────────────────────────────────────────────────────

  /** `false` quando não há o que desfazer aqui, e a tecla fica para o navegador. */
  undo(): boolean {
    return this.step("undo");
  }

  redo(): boolean {
    return this.step("redo");
  }

  private step(name: "undo" | "redo"): boolean {
    const { manager, state } = this;
    if (!manager) return false;
    if (isTypingTarget(document.activeElement)) this.commit();
    if (!(name === "undo" ? state.canUndo : state.canRedo)) return false;
    this.move = null;
    this.quietly(() => manager[name]());
    this.host.undone();
    return true;
  }

  /** Apaga o que está selecionado. */
  remove(): void {
    this.manager?.delete();
  }

  /** Se tudo o que há no `annotationStorage` está como veio do arquivo. */
  isPristine(): boolean {
    if (this.state.canUndo) return false;
    for (const [, value] of this.pdf?.annotationStorage ?? []) {
      if (!isEditor(value) || value.annotationElementId === null) return false;
      if (value.serialize() !== null) return false;
    }
    return true;
  }

  /** Se a anotação `id` do arquivo foi apagada. */
  isDeleted(id: string): boolean {
    return this.manager?.isDeletedAnnotationElement(id) === true;
  }

  /** O que se fez ou mudou desde que o documento abriu, e ainda está nele. */
  edits(): EditedMark[] {
    return this.allEditors().flatMap((editor) => {
      const kind = KINDS.get(editor.mode);
      if (!kind || editor.deleted || editor.isEmpty()) return [];
      const data = editor.serialize();
      const born = this.births.get(editor) ?? null;
      if (!data && !born) return [];
      const text = kind === "text" ? { text: data?.value ?? null } : editor.comment;
      return {
        id: editor.uid,
        born,
        page: editor.pageIndex + 1,
        kind,
        text: text && (text.text ?? ""),
        color: editor.color ?? null,
        rect: editor.getPDFRect(),
        quads: data?.quadPoints ?? null,
      };
    });
  }

  // ── Sem abrir a barra ─────────────────────────────────────────────────────

  /** Se há texto do documento selecionado. */
  get hasTextSelection(): boolean {
    return selectedRange(this.container) !== null;
  }

  /** Realça o texto selecionado, na cor dada ou na escolhida por último. */
  async highlight(color = chosenStyle("highlight").color): Promise<void> {
    const { manager } = this;
    const range = selectedRange(this.container);
    if (!manager || !range) return;
    if (!this.state.allowed) {
      await explainForbidden(this.host.name);
      return;
    }
    const parts = selectedLines(range, manager, this.viewer, this.container);
    if (parts === null) {
      toast("warning", "O trecho é longo demais para realçar de uma vez. Selecione menos páginas.");
      return;
    }
    if (parts.length === 0) return;
    const editors = await Promise.all(
      parts.map(async ({ layer, rects, text }) => {
        const editor = await layer.deserialize({
          annotationType: Mode.HIGHLIGHT,
          color: channels(color),
          opacity: 1,
          quadPoints: quadPoints(rects),
          rect: bounds(rects),
          rotation: 0,
          pageIndex: layer.pageIndex,
        });
        return { layer, editor, text };
      }),
    );
    if (this.signal.aborted) return;
    this.asOneStep(() => {
      this.quietly(() => {
        for (const { layer, editor, text } of editors) {
          if (!editor) continue;
          layer.addOrRebuild(editor);
          nameHighlight(editor.div, text);
          // Fora do modo de anotar, a camada sem nada fica escondida.
          layer.div.hidden = false;
          if (this.mode === Mode.NONE) {
            editor.disableEditing();
            editor.disable();
          }
        }
        manager.unselectAll();
      });
    });
    document.getSelection()?.empty();
    tryStyle("highlight", { color });
    keepStyle("highlight");
    this.refreshSelection();
  }

  /** A anotação que está num ponto da janela; a de cima, se houver mais de uma. */
  at(x: number, y: number): AnnotationTarget | null {
    return this.manager && annotationAt(this.manager, this.viewer, this.container, { x, y });
  }

  /** Abre a barra com a anotação selecionada; o texto, já para escrever. */
  async edit({ uid, kind }: AnnotationTarget): Promise<void> {
    this.setTool("select");
    if (this.mode === Mode.NONE)
      await this.enter(Mode.POPUP, { editId: uid, typing: kind === "text" });
    else this.withSelected(uid, (editor) => void (kind === "text" && editor.enterInEditMode()));
  }

  /** O clique duplo na anotação feita agora; o da que veio no arquivo, o pdf.js atende. */
  private open(x: number, y: number): void {
    const target = this.mode === Mode.NONE ? this.at(x, y) : null;
    if (!target || this.editorBy(target.uid)?.annotationElementId !== null) return;
    // O navegador selecionou a palavra que está debaixo dela.
    document.getSelection()?.empty();
    void this.edit(target);
  }

  removeAt({ uid }: AnnotationTarget): Promise<void> {
    return this.change(uid, () => this.manager?.delete());
  }

  recolor({ uid, kind }: AnnotationTarget, color: string): Promise<void> {
    if (kind === "image") return Promise.resolve();
    const param = PARAMS[kind].color;
    return this.change(uid, () => {
      if (param !== undefined) this.manager?.updateParams(param, color);
    });
  }

  /** Prende um comentário à anotação; vazio, tira o que havia. */
  comment({ uid }: AnnotationTarget, text: string): Promise<void> {
    return this.change(uid, (editor) => {
      const before: string = editor.comment?.text ?? "";
      this.manager?.addCommands({
        cmd: () => {
          editor.comment = text;
        },
        undo: () => {
          editor.comment = before;
        },
        mustExec: true,
      });
    });
  }

  /** Muda uma anotação sem sair da leitura; uma mudança espera a anterior. */
  private change(uid: string, work: (editor: Editor) => void): Promise<void> {
    const changing = (this.changing ?? Promise.resolve())
      .then(() => this.changeNow(uid, work))
      .finally(() => {
        if (this.changing === changing) this.changing = null;
      });
    this.changing = changing;
    return changing;
  }

  private async changeNow(uid: string, work: (editor: Editor) => void): Promise<void> {
    // A que veio no arquivo só se muda no modo de anotar, que a carrega: ele entra e sai sem a
    // barra aparecer.
    const visit = this.mode === Mode.NONE && this.editorBy(uid)?.annotationElementId !== null;
    if (visit) await this.enter(Mode.POPUP);
    // Selecionada, a anotação ganha no pdf.js uma barra que ele monta aos poucos; se ela saísse
    // antes de a barra estar pronta, o resto da montagem falharia.
    await this.editorBy(uid)?.addEditToolbar();
    this.quietly(() => this.withSelected(uid, work));
    if (visit && this.state.tool === null) await this.enter(Mode.NONE);
  }

  private withSelected(uid: string, work: (editor: Editor) => void): void {
    const editor = this.editorBy(uid);
    if (!editor) return;
    this.manager?.setSelected(editor);
    work(editor);
  }

  private editorBy(uid: string): Editor | null {
    return this.allEditors().find((editor) => editor.uid === uid) ?? null;
  }

  private allEditors(): Editor[] {
    const editors: Editor[] = [];
    for (let page = 0; page < this.viewer.pagesCount; page += 1) {
      editors.push(...(this.manager?.getEditors(page) ?? []));
    }
    return editors;
  }

  // ── Imagem ────────────────────────────────────────────────────────────────

  /** Pede a imagem ao seletor nativo e a põe no meio do que está à vista da página. */
  async insertImage(): Promise<void> {
    if (this.state.inserting) return;
    if (!this.state.allowed) {
      await explainForbidden(this.host.name);
      return;
    }
    this.state.inserting = true;
    this.host.changed();
    try {
      const bytes = await pickImage();
      if (bytes && !this.signal.aborted) await this.place(new Blob([bytes]));
    } catch (error) {
      toast("error", toFailure(error).message);
    } finally {
      this.state.inserting = false;
      this.host.changed();
    }
  }

  private async place(file: Blob): Promise<void> {
    const { manager, viewer } = this;
    const image = await fittedImage(file).catch(() => null);
    if (!image) {
      toast("error", "Não foi possível abrir a imagem: o arquivo está danificado.");
      return;
    }
    await this.use("select");
    const pageIndex = viewer.currentPageNumber - 1;
    const layer = await this.layerOf(pageIndex);
    if (!manager || !layer || this.signal.aborted) return;
    this.images += 1;
    const stored = await manager.imageManager.getFromBlob(
      `violeta-image-${this.images}`,
      Promise.resolve(image.blob),
    );
    if (!stored) throw new Error("the image could not be decoded");
    const { rect, rotation } = visiblePlace(viewer.getPageView(pageIndex), this.container, image);
    const editor = await layer.deserialize({
      annotationType: Mode.STAMP,
      bitmapId: stored.id,
      bitmap: stored.bitmap,
      isSvg: false,
      rect,
      rotation,
      pageIndex,
    });
    if (editor) layer.addOrRebuild(editor);
  }

  /** A camada de anotação da página, quando ela estiver desenhada. */
  private async layerOf(pageIndex: number): Promise<EditorLayer | null> {
    const { manager } = this;
    if (!manager) return null;
    return new Promise((resolve) => {
      const look = (): void => {
        const layer: EditorLayer | undefined = manager.getLayer(pageIndex);
        if (!layer && !this.signal.aborted) return;
        this.bus.off("annotationeditorlayerrendered", look);
        resolve(layer ?? null);
      };
      this.bus.on("annotationeditorlayerrendered", look);
      this.signal.addEventListener("abort", look, { once: true });
      look();
    });
  }

  // ── Teclado ───────────────────────────────────────────────────────────────

  /**
   * Se a tecla é da anotação, e não da leitura: a seta move a que está selecionada, e Enter ou
   * espaço, na ferramenta de texto, abrem uma caixa nova.
   */
  ownsKey(event: KeyboardEvent): boolean {
    if (this.mode === Mode.NONE || !this.container.contains(document.activeElement)) return false;
    if (event.key in ARROWS) return this.manager?.hasSelection === true;
    if (event.key === " ") return this.state.tool === "text";
    return event.key === "a" && event.ctrlKey;
  }

  /** O que o pdf.js faria com a tecla, com as regras do app. */
  private onKey(event: KeyboardEvent, handle: (event: KeyboardEvent) => void): void {
    if (hasLayer() || event.defaultPrevented || isTypingTarget(event.target)) return;
    const { key } = event;
    if (key === "Escape") {
      event.preventDefault();
      this.leave();
    } else if (key in ARROWS) {
      this.onArrow(event);
    } else if (!this.isForeign(event)) {
      handle(event);
    }
  }

  /** O Esc termina o desenho em curso; sem ele, volta à leitura. */
  private leave(): void {
    if (this.drawing) {
      this.commit();
      return;
    }
    this.host.focusDocument();
    this.close();
  }

  private onArrow(event: KeyboardEvent): void {
    const [x, y] = ARROWS[event.key] ?? [0, 0];
    if (!this.ownsKey(event) || event.altKey || event.shiftKey) return;
    event.preventDefault();
    const step = event.ctrlKey ? STEPS.big : STEPS.small;
    this.moveSelected(x * step, y * step);
  }

  /** As teclas do pdf.js que aqui são de outro: o desfazer, um comando do app que vale também
   * fora do modo de anotar, e o que criaria uma anotação no meio da página — só o texto nasce
   * assim. */
  private isForeign({ key, ctrlKey }: KeyboardEvent): boolean {
    if (ctrlKey && /^[yz]$/i.test(key)) return true;
    return (key === "Enter" || key === " ") && this.state.tool !== "text";
  }

  /** Move o selecionado e deixa o conjunto de toques seguidos como um passo só do desfazer. */
  private moveSelected(x: number, y: number): void {
    const { manager } = this;
    if (!manager) return;
    const editors = this.selectedEditors().filter((editor) => editor.mode !== Mode.HIGHLIGHT);
    if (editors.length === 0) return;
    const same =
      this.move?.editors.length === editors.length &&
      this.move.editors.every((editor, index) => editor === editors[index]);
    const move = {
      editors,
      x: (same ? (this.move?.x ?? 0) : 0) + x,
      y: (same ? (this.move?.y ?? 0) : 0) + y,
    };
    const shift = (dx: number, dy: number): void => {
      for (const editor of editors) {
        if (!editor.parent) continue;
        editor.translateInPage(dx, dy);
        editor.translationDone();
      }
    };
    shift(x, y);
    manager.addCommands({
      cmd: () => shift(move.x, move.y),
      undo: () => shift(-move.x, -move.y),
      mustExec: false,
      type: MOVE,
      overwriteIfSameType: same,
    });
    this.move = move;
  }

  private selectedEditors(): Editor[] {
    return this.allEditors().filter(({ isSelected }) => isSelected);
  }

  // ── O gerenciador do pdf.js ───────────────────────────────────────────────

  /** Põe as regras do app nos pontos por onde o pdf.js passa. */
  private adopt(manager: EditorManager): void {
    this.manager = manager;
    const add = manager.addCommands.bind(manager);
    manager.addCommands = (params: EditorCommand) => {
      if (this.grouping) {
        this.grouping.push(params);
        return;
      }
      this.move = null;
      add(params);
      this.host.touched();
    };
    const store = manager.addToAnnotationStorage.bind(manager);
    manager.addToAnnotationStorage = (editor) => {
      this.sign(editor);
      // Entrar no modo de anotar carrega as anotações do arquivo: nada mudou ainda.
      if (editor.annotationElementId === null) store(editor);
      else this.host.quietly(() => store(editor));
    };
    const addLayer = manager.addLayer.bind(manager);
    manager.addLayer = (layer) => {
      this.keepFocus(layer);
      cancelOwnDoubleClick(layer, manager);
      addLayer(layer);
    };
    const register = manager.registerEditorTypes.bind(manager);
    manager.registerEditorTypes = (types) => {
      this.ink = types.find(({ _editorType }) => _editorType === Mode.INK) ?? null;
      register(types);
    };
    const session = manager.setCurrentDrawingSession.bind(manager);
    manager.setCurrentDrawingSession = (layer) => {
      session(layer);
      this.drawing = layer;
    };
    const keydown = manager.keydown.bind(manager);
    manager.keydown = (event) => this.onKey(event, keydown);
    // O teclado o pdf.js já ouve desde que nasceu, com a função de antes: ouve de novo.
    manager.removeEditListeners();
    manager.addEditListeners();
    manager.setEditingState(false);
    for (const name of ["copy", "cut"] as const) {
      const handle = manager[name].bind(manager);
      manager[name] = (event) => {
        // O campo de busca e o texto da página copiam como sempre.
        if (!isTypingTarget(event.target) && manager.hasSelection) handle(event);
      };
    }
    const paste = manager.paste.bind(manager);
    manager.paste = async (event) => {
      if (isTypingTarget(event.target)) return;
      if ([...(event.clipboardData?.items ?? [])].some(({ type }) => type.startsWith("image/"))) {
        event.preventDefault();
        toast("info", "Para pôr uma imagem na página, use o botão Imagem da barra de anotação.");
        return;
      }
      await paste(event);
    };
  }

  /**
   * O pdf.js troca a anotação de lugar no documento, para a ordem de leitura, pouco depois de
   * ela nascer ou andar. O elemento perde o foco ao sair do lugar e só o recebia de volta mais
   * tarde, com o cursor no começo: o que se digitasse nesse intervalo ia para a página.
   */
  private keepFocus(layer: EditorLayer): void {
    const move = layer.moveEditorInDOM.bind(layer);
    layer.moveEditorInDOM = (editor) => {
      const { activeElement } = document;
      const focused = activeElement instanceof HTMLElement && editor.div?.contains(activeElement);
      if (focused && editor.isInEditMode()) {
        editor.div?.addEventListener("focusout", () => editor.moveInDOM(), {
          once: true,
          signal: this.signal,
        });
        return;
      }
      move(editor);
      if (focused && document.activeElement !== activeElement) {
        activeElement.focus({ preventScroll: true });
      }
    };
  }

  /** Dá à anotação nova o nome que a pessoa escreveu nas Configurações, se escreveu. */
  private sign(editor: Editor): void {
    if (editor.annotationElementId !== null || this.births.has(editor)) return;
    const { author } = settings().annotation;
    this.births.set(editor, { author, date: new Date() });
    if (author === "") return;
    const serialize = editor.serialize.bind(editor);
    // No próprio objeto: o pdf.js volta a ele, quando a mesma imagem se repete, para trocar o
    // bitmap.
    editor.serialize = (...args) => {
      const data = serialize(...args);
      return data && Object.assign(data, { user: author });
    };
  }

  /** Um só passo do desfazer para tudo o que `work` fizer. */
  private asOneStep(work: () => void): void {
    const commands: EditorCommand[] = [];
    this.grouping = commands;
    try {
      work();
    } finally {
      this.grouping = null;
    }
    if (commands.length === 0) return;
    this.manager?.addCommands({
      cmd: () => {
        for (const { cmd } of commands) cmd();
      },
      undo: () => {
        for (const { undo } of [...commands].reverse()) undo();
      },
      mustExec: false,
    });
  }

  /**
   * Faz `work` sem sair de onde a pessoa está: a anotação que nasce, muda ou volta pede o foco
   * e, com ele, a troca de modo. Com a barra fechada, as camadas ficam inertes enquanto isso, e
   * o pedido não acha a quem.
   */
  private quietly(work: () => void): void {
    const layers =
      this.state.tool === null
        ? this.container.querySelectorAll<HTMLElement>(".annotationEditorLayer")
        : [];
    for (const layer of layers) layer.inert = true;
    this.quiet = true;
    try {
      work();
    } finally {
      this.quiet = false;
      if (this.state.tool === null) this.manager?.unselectAll();
      for (const layer of layers) layer.inert = false;
    }
  }

  private warnUnprintable(text: string): void {
    const news = unprintable(text).filter((char) => !this.warned.has(char));
    if (news.length === 0) return;
    for (const char of news) this.warned.add(char);
    toast("warning", `“${news.join(" ")}” pode não aparecer em outros leitores de PDF.`);
  }
}

interface ModeRequest {
  mode: number;
  editId?: string | null;
  mustEnterInEditMode?: boolean;
}

interface EditingStates {
  hasSomethingToUndo?: boolean;
  hasSomethingToRedo?: boolean;
}

/** O tipo do comando de mover, que o pdf.js compara para juntar um com o seguinte. */
const MOVE = 1000;

function styledBy(tool: AnnotationTool | null): StyledKind | null {
  return tool === "select" ? null : tool;
}

/** O leitor de tela diz o que foi realçado, e não só que há um realce. */
function nameHighlight(node: HTMLElement | null, text: string): void {
  // Com a chave de tradução, o nome genérico do pdf.js voltaria por cima.
  node?.removeAttribute("data-l10n-id");
  node?.setAttribute("aria-label", `Realce: ${text}`);
}

function isEditor(value: unknown): value is Editor {
  return typeof value === "object" && value !== null && "annotationElementId" in value;
}

/**
 * Fora do modo de anotar, o pdf.js toma por clique duplo dois toques quaisquer em meio segundo:
 * dois do botão direito, ou um aqui e outro adiante, abririam a anotação e fechariam o menu. O
 * ouvinte dele nasce cancelado, e o clique duplo quem reconhece é o navegador.
 */
function cancelOwnDoubleClick(layer: EditorLayer, manager: EditorManager): void {
  const disable = layer.disable.bind(layer);
  layer.disable = () => {
    const { combinedSignal } = manager;
    manager.combinedSignal = () => AbortSignal.abort();
    try {
      disable();
    } finally {
      manager.combinedSignal = combinedSignal;
    }
  };
}
