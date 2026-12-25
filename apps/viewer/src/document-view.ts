// Uma aba de documento: o visualizador do pdf.js, a barra lateral e o painel de anexos.
//
// O pdf.js desenha e busca; o Rust lê os anexos. Os dois leem os mesmos bytes, e por isso
// a senha que o usuário dá ao pdf.js é repassada ao Rust quando o painel pede a lista.

import { error as logError } from "@tauri-apps/plugin-log";

import { AnnotationBar } from "./annotation-bar";
import { HIGHLIGHT_COLORS } from "./annotation-style";
import { Annotator } from "./annotations";
import { announce } from "./announcer";
import { type AreaRequest, pickArea } from "./area-picker";
import type { OpenPdf } from "./assembly";
import { AttachmentsPanel } from "./attachments";
import { Bookmarks } from "./bookmarks";
import { CommentSource } from "./comment-source";
import { CommentsPanel } from "./comments-panel";
import { copyDocumentText } from "./copy";
import { askPassword } from "./dialogs";
import { DocumentFind, type FindOptions, type FindState } from "./document-find";
import { type DocumentSource, openSource } from "./document-source";
import { hasText } from "./document-text";
import { el } from "./dom";
import { showExtraction } from "./extract-dialog";
import { FileNotice } from "./file-notice";
import { Foreground } from "./foreground";
import { FormCalculator } from "./form-calculation";
import { type FormArea, formArea } from "./form-isolation";
import { nameFormFields } from "./form-names";
import { formatBytes } from "./format";
import { foundPlace, landOn } from "./found-place";
import { Gestures } from "./gestures";
import { HandTool } from "./hand-tool";
import { icon } from "./icons";
import {
  type DocumentInfo,
  documentShown,
  type IpcFailure,
  listAttachments,
  listSignatures,
  openExternalLink,
  type ReadingView,
  toFailure,
  type VerifiedListing,
  verifySignatures,
} from "./ipc";
import { attachmentLinks, linkService, UNFOLLOWED } from "./link-service";
import { linkText } from "./link-text";
import { MarkSpotlight } from "./mark-spotlight";
import { linkEventBus, Navigation } from "./navigation";
import { NightPhotos } from "./night-photos";
import { NO_WISHES, type OpeningWishes, openingWishes } from "./opening-wishes";
import { watchPageFailures } from "./page-failures";
import { labelOf, pageFromText, spokenPage, usefulLabels } from "./page-labels";
import { isInternalLink } from "./page-link";
import { heightInArea } from "./page-point";
import { type Occasion, PanelsAside } from "./panels-aside";
import {
  createL10n,
  type EventBus,
  IMAGE_RESOURCES_PATH,
  OPEN_OPTIONS,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
  type PDFLinkService,
  type PDFViewer,
  pdfjsLib,
  viewerLib,
} from "./pdfjs";
import { PresentedPages } from "./presented-pages";
import { printDocument } from "./print";
import { showProperties } from "./properties";
import { ReadingMemory } from "./reading-memory";
import { copyRegion } from "./region-copy";
import { DocumentSaver, type SignedState } from "./saving";
import { ScrollPlace } from "./scroll-place";
import { selectionEdge } from "./select-all";
import { settings } from "./settings";
import { Sidebar, type SidebarHost } from "./sidebar";
import { MATCHES } from "./sidebar-sections";
import type { SignatureReading } from "./signature-notes";
import { SignatureNotice, showSignatures } from "./signatures";
import { exportDocumentText } from "./text-export";
import type { Term } from "./text-search";
import { button, toast } from "./ui";
import { modeName, SCROLL_MODES, SPREAD_MODES } from "./view-modes";
import { ViewportFit } from "./viewport-fit";

/** Selecionar o texto ou arrastar a página. */
export type Pointer = "hand" | "select";

export interface ViewState {
  loaded: boolean;
  page: number;
  /** O número que o documento dá à página atual ("iii"), quando não é o da posição dela. */
  pageLabel: string | null;
  pages: number;
  canGoBack: boolean;
  canGoForward: boolean;
  scale: number;
  scaleValue: string;
  /** A página já vai de um lado ao outro da área do documento. */
  fillsWidth: boolean;
  rotation: number;
  scrollMode: number;
  spreadMode: number;
  /** A barra lateral foi pedida; na janela estreita, a gaveta aberta toma o lugar dela. */
  sidebarOpen: boolean;
  /** A barra lateral está à vista. */
  sidebarShown: boolean;
  /** O `id` da seção que a barra lateral mostra, ou mostraria se estivesse aberta. */
  sidebarSection: string | null;
  drawerOpen: boolean;
  nightMode: boolean;
  attachmentCount: number | null;
  attachmentsFailed: boolean;
  /** Há alteração que não está salva em arquivo nenhum. */
  modified: boolean;
  /** Se há o que salvar: alteração por salvar, ou que só está numa cópia. */
  canSave: boolean;
  /** O que o mouse faz na página enquanto não se anota nela. */
  pointer: Pointer;
  /** A barra de anotação está aberta. */
  annotating: boolean;
  /** A página em leitura tem um marcador da pessoa. */
  bookmarked: boolean;
  /** O documento tem assinatura digital que o app conseguiu ler. */
  signed: boolean;
  /** `false` quando o documento parece digitalizado; `null` enquanto não se sabe. */
  hasText: boolean | null;
  find: FindState;
}

export interface DocumentHost {
  /** Abre o documento numa aba, à frente ou não; com `found`, já com a busca por ele feita. */
  openDocument(info: DocumentInfo, found: Term | null, front: boolean): void;
  changed(view: DocumentView): void;
  close(view: DocumentView): void;
  /** Traz a aba para a frente. */
  activate(view: DocumentView): void;
  /** Mostra o arquivo como ele está agora no disco. */
  reload(view: DocumentView): void;
  /** O documento rolou; com `settling`, foi ele se acomodando, e não a pessoa. */
  scrolled(view: DocumentView, settling: boolean): void;
  /** O documento apareceu na tela, no ponto em que estava. */
  appeared(view: DocumentView): void;
}

/** Em uso, ao lado do que está em uso, ou fora da tela. */
export type Place = "active" | "beside" | "hidden";

/** Até esta largura da aba, em pixels, a barra lateral e a gaveta não cabem juntas. */
const ONE_PANEL = 1100;

/** Abaixo desta, o painel aberto cobre um pedaço da página: ao lado dele, ela não se leria. */
const PANELS_OVER = 800;

export class DocumentView {
  readonly root: HTMLElement;
  readonly state: ViewState;
  readonly findOptions: FindOptions;
  readonly saver: DocumentSaver;
  readonly annotator: Annotator;
  private readonly container: HTMLDivElement;
  private readonly area: FormArea;
  private readonly calculator: FormCalculator;
  private readonly eventBus: EventBus;
  private readonly linkService: PDFLinkService;
  private readonly search: DocumentFind;
  private readonly viewer: PDFViewer;
  private readonly navigation: Navigation;
  private readonly fit: ViewportFit;
  private readonly gestures: Gestures;
  private readonly memory: ReadingMemory;
  private readonly l10n = createL10n();
  readonly panel: AttachmentsPanel;
  private readonly loadingNote: HTMLElement;
  private readonly sidebarSlot = el("div", { class: "sidebar-slot" });
  /** O aviso de que o arquivo mudou no disco. */
  readonly fileNotice = new FileNotice(() => this.host.reload(this));
  private readonly annotationBar: AnnotationBar;
  private readonly spotlight: MarkSpotlight;
  private readonly nightPhotos: NightPhotos;
  private readonly bookmarks: Bookmarks;
  /** Existe a partir da primeira vez em que a seção aparece. */
  private comments: CommentsPanel | null = null;
  /** Onde o pdf.js diz ao leitor de tela o que acabou de entrar na página. */
  private readonly announcer = el("div", { class: "visually-hidden", attrs: { role: "status" } });
  private readonly signatureNotice = new SignatureNotice(() => void this.showSignatures());
  private signatures: Promise<SignatureReading> = Promise.resolve({
    signatures: [],
    incomplete: false,
  });
  /** A conferência pedida, para o arquivo como está gravado; `null` se ninguém a pediu. */
  private verification: Promise<VerifiedListing> | null = null;
  private source: DocumentSource | null = null;
  private loadingTask: PDFDocumentLoadingTask | null = null;
  private pdf: PDFDocumentProxy | null = null;
  private sidebar: Sidebar | null = null;
  private pageLabels: string[] | null = null;
  private password: string | null = null;
  private tellPasswordAsked = (): void => undefined;
  /** Chega quando o documento pede a senha. */
  private readonly passwordAsked = new Promise<void>((resolve) => {
    this.tellPasswordAsked = resolve;
  });
  private loading: Promise<void> | null = null;
  /** O pdf.js já leu todas as páginas. */
  private settled = false;
  /** O que a tela diz de o documento não ter aberto. */
  private failure: string | null = null;
  /** Tenta abrir de novo o documento que falhou. */
  retry = (): void => undefined;
  /** A seção da barra lateral em que a pessoa estava na aba de que esta tomou o lugar. */
  private section: string | null = null;
  /** Se a pessoa quer o painel lateral, que numa janela estreita começa fechado mesmo assim. */
  private sidebarWanted: boolean;
  /** Se já se sabe como o painel de anexos fica: a pessoa mexeu nele, agora ou da última vez. */
  private drawerSettled: boolean;
  /** Se o Rust ainda espera saber que o documento apareceu. */
  private unannounced = true;
  private destroyed = false;
  /** Acaba com a aba: o que ainda perguntava algo sobre o documento desiste. */
  private readonly lifetime = new AbortController();
  private readonly foreground = new Foreground();
  private readonly hand: HandTool;
  private readonly presented: PresentedPages;
  /** Como os painéis voltam a ficar depois da tela cheia e da dividida, que os tiram da frente. */
  private readonly aside = new PanelsAside();
  private place: Place = "hidden";
  /** Onde a rolagem está, para quem a leva junto com a de outro documento. */
  readonly scroll: ScrollPlace;
  /** A área que a pessoa está marcando na página, enquanto a marca. */
  private picking: AbortController | null = null;
  /** A aba é estreita demais para a barra lateral e a gaveta ao mesmo tempo. */
  private onePanel = false;
  /** Tira da tela o aviso de que há anexos. */
  private dismissNotice: (() => void) | null = null;
  /** Já se avisou que há anexos. */
  private attachmentsTold = false;

  constructor(
    readonly info: DocumentInfo,
    private readonly host: DocumentHost,
  ) {
    this.eventBus = new viewerLib.EventBus();
    this.linkService = linkService(linkEventBus(this.eventBus), {
      print: () => void this.print(),
      saveCopy: () => void this.saver.saveCopy(),
    });
    this.search = new DocumentFind(this.eventBus, this.linkService, {
      visible: () => this.foreground.active,
      changed: () => {
        this.sidebar?.searchChanged();
        this.host.changed(this);
      },
      firstMatch: () => {
        this.setHasText(true);
        this.navigation.leave();
      },
      searched: () => this.sidebar?.searchChanged(),
    });
    this.findOptions = this.search.options;
    const { reading } = settings();
    const { view } = info;
    this.sidebarWanted = view?.sidebar ?? reading.sidebar;
    this.drawerSettled = view !== null;
    this.state = {
      loaded: false,
      page: 1,
      pageLabel: null,
      pages: 0,
      canGoBack: false,
      canGoForward: false,
      scale: 1,
      scaleValue: view?.zoom ?? reading.zoom,
      fillsWidth: false,
      rotation: view?.rotation ?? 0,
      scrollMode: SCROLL_MODES[view?.scrollMode ?? reading.scrollMode],
      spreadMode: SPREAD_MODES[view?.spreadMode ?? reading.spreadMode],
      sidebarOpen: this.sidebarWanted && window.innerWidth >= ONE_PANEL,
      sidebarShown: false,
      sidebarSection: null,
      drawerOpen: view?.drawer ?? false,
      nightMode: reading.nightMode,
      attachmentCount: null,
      attachmentsFailed: false,
      modified: false,
      canSave: false,
      pointer: "select",
      annotating: false,
      bookmarked: false,
      signed: false,
      hasText: null,
      find: this.search.state,
    };
    this.saver = new DocumentSaver(info, {
      changed: () => {
        this.state.modified = this.saver.modified;
        this.state.canSave = this.saver.canSave;
        this.host.changed(this);
      },
      written: () => this.loadSignatures(),
      signed: () => this.signedState(),
      finishEditing: () => this.finishEditing(),
      untouched: () => this.annotator.isPristine(),
    });
    const viewerElement = el("div", { class: "pdfViewer" });
    this.container = el(
      "div",
      {
        class: "viewer-container",
        // É aqui que o foco chega quando o documento abre: o nome diz qual.
        attrs: { tabindex: "0", role: "region", "aria-label": `Documento ${info.name}` },
      },
      [selectionEdge(), viewerElement, selectionEdge()],
    );
    this.loadingNote = el("div", { class: "load-note", attrs: { role: "status" } }, [
      el("span", { class: "spinner" }),
      el("span", {
        text: `Abrindo ${info.name}${info.size === null ? "" : ` · ${formatBytes(info.size)}`}`,
      }),
    ]);
    // A barra nasce antes de haver quem a atenda: o `Annotator` precisa do visualizador, e ele
    // da página em que a barra está.
    this.annotationBar = new AnnotationBar({
      use: (tool) => this.annotator.use(tool),
      setStyle: (change) => this.annotator.setStyle(change),
      keepStyle: () => this.annotator.keepStyle(),
      insertImage: () => this.annotator.insertImage(),
      undo: () => this.annotator.undo(),
      redo: () => this.annotator.redo(),
      remove: () => this.annotator.remove(),
      close: () => this.closeAnnotations(),
    });
    this.panel = new AttachmentsPanel(
      {
        documentId: info.id,
        openDocument: (opened, found, front) => host.openDocument(opened, found, front),
      },
      () => this.setDrawer(false),
    );
    this.area = formArea([this.container, this.loadingNote]);
    this.calculator = new FormCalculator(this.area.root, {
      enabled: () => settings().forms.calculate,
      signed: () => this.signedState(),
      undone: () => this.saver.undone(),
    });
    this.root = el("section", { class: "workspace", dataset: { doc: String(info.id) } }, [
      this.sidebarSlot,
      el("div", { class: "viewer-wrap" }, [
        el("div", { class: "notices" }, [
          this.fileNotice.root,
          this.signatureNotice.root,
          this.calculator.notice.root,
        ]),
        this.annotationBar.root,
        this.area.root,
        this.announcer,
      ]),
      this.panel.announcement,
      this.panel.root,
    ]);

    // O `viewerAlert` falta nos tipos do pdf.js, e o literal passado direto seria recusado.
    const options = {
      container: this.container,
      viewer: viewerElement,
      eventBus: this.eventBus,
      linkService: this.linkService,
      findController: this.search.controller,
      imageResourcesPath: IMAGE_RESOURCES_PATH,
      l10n: this.l10n,
      viewerAlert: this.announcer,
      downloadManager: attachmentLinks(() => this.setDrawer(true)),
      annotationEditorHighlightColors: HIGHLIGHT_COLORS,
      // Faz o pdf.js anotar onde pôs cada imagem (`night-photos.ts`). O que ele oferece com isso,
      // uma cópia de cada imagem na camada de texto, fica de fora: nenhuma chega a este tamanho.
      imagesRightClickMinSize: Number.POSITIVE_INFINITY,
    };
    this.viewer = new viewerLib.PDFViewer(options);
    this.annotator = new Annotator(
      this.eventBus,
      this.viewer,
      this.container,
      {
        name: info.name,
        changed: () => this.renderAnnotations(),
        touched: () => {
          this.saver.touch();
          this.comments?.changed();
        },
        undone: () => {
          this.saver.undone();
          this.comments?.changed();
        },
        quietly: (work) => this.saver.quietly(work),
        focusDocument: () => this.focus(),
      },
      this.lifetime.signal,
    );
    this.linkService.setViewer(this.viewer);
    void this.l10n.translate(this.container);
    void this.l10n.translate(this.announcer);
    this.scroll = new ScrollPlace(this.container, this.viewer);
    this.fit = new ViewportFit(
      this.container,
      this.viewer,
      this.scroll,
      () => this.state.scaleValue,
      () => this.annotator.isBusy,
      (visible) => (visible ? this.reachedScreen() : this.leftScreen()),
      () => this.viewChanged(),
    );
    this.gestures = new Gestures(this.container, this.viewer);
    this.hand = new HandTool(this.container, this.lifetime.signal);
    this.navigation = new Navigation(this.eventBus, this.linkService, this.viewer, () => {
      this.state.canGoBack = this.navigation.canGoBack;
      this.state.canGoForward = this.navigation.canGoForward;
      this.host.changed(this);
    });
    this.presented = new PresentedPages(
      this.viewer,
      this.eventBus,
      this.navigation,
      this.state,
      (value) => this.setScale(value),
    );
    this.nightPhotos = new NightPhotos(this.viewer, this.eventBus);
    nameFormFields(this.eventBus, async () => (await this.pdf?.getFieldObjects()) ?? null);
    this.spotlight = new MarkSpotlight(this.viewer, this.navigation, this.container);
    this.bookmarks = new Bookmarks({
      documentId: info.id,
      attached: info.path === null,
      pages: () => this.state.pages,
      pageName: (page) => this.pageName(page),
      goToPage: (page) => this.goToPage(page),
      reveal: () => {
        this.setSidebar(true);
        this.sidebar?.sections.show("outline");
      },
      changed: () => this.renderBookmarked(),
    });
    this.memory = new ReadingMemory(info, this.viewer, this.navigation, () => this.readingView());
    this.wireEvents();
    this.fitPanels();
    this.applyLayout();
    const { signal } = this.lifetime;
    // Fora da tela a aba não tem largura, e acompanha a da janela.
    window.addEventListener("resize", () => this.fitPanels(), { signal });
    const resizing = new ResizeObserver(() => this.fitPanels());
    resizing.observe(this.root);
    signal.addEventListener("abort", () => resizing.disconnect(), { once: true });
  }

  // ── Carga ─────────────────────────────────────────────────────────────────

  /** Carrega o documento, uma vez só. */
  load(): Promise<void> {
    this.loading ??= this.fetchAndShow();
    return this.loading;
  }

  /** Espera o documento abrir, com a aba escondida. Devolve o que a tela diz de não ter dado;
   * `null` se deu, ou se falta a senha, que se pede com a aba à vista. */
  async opened(): Promise<string | null> {
    await Promise.race([this.load(), this.passwordAsked]);
    // A primeira página que não se lê também é não ter aberto.
    const { firstPagePromise, pagesPromise } = this.viewer;
    if (this.state.loaded) {
      await Promise.race([firstPagePromise, pagesPromise]).catch(() => undefined);
    }
    return this.failure;
  }

  /** O documento está carregado, ou a caminho. */
  get holding(): boolean {
    return this.loading !== null && this.failure === null;
  }

  /** Se outra aba pode tomar o lugar desta sem que nada se perca: ela está fora da vista, e
   * nada depende do que está carregado — uma alteração, mesmo já salva ou desfeita, a barra de
   * anotação aberta, uma busca, anexos marcados, páginas selecionadas ou uma cópia em curso. */
  get canRest(): boolean {
    return (
      this.selectedPages.length === 0 &&
      this.state.loaded &&
      this.settled &&
      !this.foreground.active &&
      this.saver.revision === 0 &&
      !this.saver.saving &&
      !this.state.annotating &&
      this.annotator.isPristine() &&
      this.state.find.query === "" &&
      !this.panel.inUse &&
      !this.root.classList.contains("copying")
    );
  }

  /** A pessoa está marcando uma área da página, selecionando páginas ou as apresentando, e trocar
   * de documento agora a interromperia. */
  get engaged(): boolean {
    return this.picking !== null || this.presented.on || this.selectedPages.length > 0;
  }

  /** O documento não abriu, e a tela diz por quê. */
  get failed(): boolean {
    return this.failure !== null;
  }

  private async fetchAndShow(): Promise<void> {
    this.unannounced = true;
    try {
      const source = await openSource(this.info.id);
      if (this.destroyed) return;
      this.source = source;
      this.info.size ??= source.size;
      const task = pdfjsLib.getDocument({
        ...source.parameters,
        // A senha que a pessoa já deu abre o documento de novo sem perguntar.
        ...(this.password === null ? {} : { password: this.password }),
        ...OPEN_OPTIONS,
      });
      this.loadingTask = task;
      task.onPassword = (update: (password: string) => void, reason: number) => {
        this.announce();
        this.tellPasswordAsked();
        const retry = reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD;
        void this.askPassword(retry).then((password) => {
          if (this.destroyed) return;
          if (password === null) {
            toast("info", `${this.info.name} foi fechado: a senha não foi informada.`);
            this.host.close(this);
            return;
          }
          this.password = password;
          update(password);
        });
      };
      const { pdf, wishes } = await Promise.race([this.loaded(task), source.lost]);
      if (this.destroyed) {
        void pdf.loadingTask.destroy();
        return;
      }
      this.pdf = pdf;
      this.saver.attach(pdf);
      this.calculator.attach(pdf);
      if (wishes.page !== null) this.memory.startAt(wishes.page);
      this.state.spreadMode = wishes.spreadMode ?? this.state.spreadMode;
      watchPageFailures(pdf, this.viewer, this.eventBus);
      this.viewer.setDocument(pdf);
      void this.annotator.attach(pdf);
      this.viewer.pagesPromise?.then(
        () => {
          this.settled = true;
        },
        // A primeira página ilegível falha aqui, depois de o documento já ter sido aceito.
        (error: unknown) => {
          if (!this.destroyed) this.showLoadError(error);
        },
      );
      this.linkService.setDocument(pdf, null);
      this.state.pages = pdf.numPages;
      this.state.loaded = true;
      this.loadingNote.remove();
      const host: SidebarHost = {
        goToPage: (page) => this.goToPage(page),
        extractPages: () => void this.extractPages(),
        goToDestination: (dest) => this.linkService.goToDestination(dest as string),
        openLink: (url, label) => void this.openLink(url, label),
        runAction: (action) => this.linkService.executeNamedAction(action),
        showAttachments: () => this.setDrawer(true),
        heightOf: (point) => heightInArea(this.container, this.viewer, point),
        search: this.search,
        hasText: () => this.state.hasText,
        pageName: (page) => this.pageName(page),
        goToMatch: (index) => this.goToMatch(index),
        sectionChanged: (id) => {
          this.state.sidebarSection = id;
          this.host.changed(this);
        },
        // O visualizador solta os dados da página, se não a estiver mostrando.
        thumbnailRendered: (pageNumber, pdfPage) =>
          this.eventBus.dispatch("thumbnailrendered", { source: this, pageNumber, pdfPage }),
      };
      this.sidebar = new Sidebar(pdf, host, this.bookmarks.root);
      this.sidebar.sections.add({
        id: "comments",
        label: "Comentários",
        icon: "comment",
        create: (panel) => {
          this.comments = new CommentsPanel(new CommentSource(pdf, this.annotator), {
            pageName: (page) => this.pageName(page),
            show: (mark) => this.spotlight.show(mark),
          });
          panel.append(this.comments.root);
          return this.comments;
        },
      });
      this.sidebar.begin(this.section);
      this.sidebarSlot.append(this.sidebar.root);
      if (this.search.state.status !== "idle") this.sidebar.searchStarted();
      this.sidebar.setOpen(this.state.sidebarShown);
      this.host.changed(this);
      source.lost.catch((error: unknown) => this.tellLost(error));
      void this.bookmarks.load();
      if (this.container.clientWidth === 0) this.announce();
      else void this.viewer.onePageRendered.then(() => this.announce());
      void this.loadAttachments();
      void this.loadPageLabels(pdf);
      void this.probeText(pdf);
      this.loadSignatures();
    } catch (error) {
      if (this.destroyed) return;
      // Sem a faixa que não veio, o pdf.js continuaria à espera dela.
      if (!this.pdf) void this.loadingTask?.destroy();
      this.panel.setFailure(toFailure(isIpcFailure(error) ? error : UNREADABLE));
      this.showLoadError(error);
    }
  }

  /** O documento que a tarefa carrega, e o que ele pede ao abrir pela primeira vez. */
  private async loaded(
    task: PDFDocumentLoadingTask,
  ): Promise<{ pdf: PDFDocumentProxy; wishes: OpeningWishes }> {
    const pdf = await task.promise;
    // Lido por faixas ou não, o visualizador mede todas as páginas: se as supusesse do tamanho
    // da primeira, a rolagem andaria sozinha a cada uma que se revelasse de outro.
    pdf.loadingParams.disableAutoFetch = false;
    return { pdf, wishes: this.info.view ? NO_WISHES : await openingWishes(pdf) };
  }

  /** As páginas que faltavam ler não vão aparecer; as que já se leram continuam. */
  private tellLost(error: unknown): void {
    if (this.destroyed) return;
    void logError(`could not read part of a document: ${String(error)}`);
    toast(
      "error",
      `Uma parte de ${this.info.name} não pôde ser lida. Feche o documento e abra-o de novo.`,
    );
  }

  /**
   * Pede a senha com a aba à vista, para o pedido ser sempre do documento que está na tela. Se
   * ela sai da frente, ele se recolhe, e volta com ela.
   */
  private async askPassword(retry: boolean): Promise<string | null> {
    for (;;) {
      const leaving = await this.foreground.arrival();
      const signal = AbortSignal.any([leaving, this.lifetime.signal]);
      const password = await askPassword(this.info.name, retry, signal);
      if (password !== null || !leaving.aborted || this.destroyed) return password;
    }
  }

  private async loadPageLabels(pdf: PDFDocumentProxy): Promise<void> {
    // Rótulo que não se lê fica como documento sem rótulo: as posições continuam valendo.
    const labels = usefulLabels(await pdf.getPageLabels().catch(() => null));
    if (!labels) return;
    // Antes disto o visualizador ainda não tem as páginas em que pôr os rótulos.
    await this.viewer.firstPagePromise;
    if (this.destroyed) return;
    this.pageLabels = labels;
    this.viewer.setPageLabels(labels);
    this.sidebar?.setLabels(labels);
    this.bookmarks.renamePages();
    this.comments?.renamePages();
    this.state.pageLabel = labelOf(labels, this.state.page);
    this.host.changed(this);
  }

  /** Espera a primeira página aparecer, para não atrasá-la. */
  private async probeText(pdf: PDFDocumentProxy): Promise<void> {
    await this.viewer.onePageRendered;
    const found = await hasText(pdf);
    // A busca já pode ter achado texto numa página fora da amostra.
    if (this.destroyed || this.state.hasText !== null) return;
    this.setHasText(found);
    this.host.changed(this);
  }

  /** O leitor de tela, que não vê a página, fica sabendo que não há texto nela. */
  private setHasText(found: boolean): void {
    this.state.hasText = found;
    this.sidebar?.searchChanged();
    if (found) this.container.removeAttribute("aria-description");
    else {
      this.container.setAttribute(
        "aria-description",
        "Documento digitalizado: as páginas são imagens, sem texto para buscar ou copiar.",
      );
    }
  }

  private async loadAttachments(): Promise<void> {
    try {
      const listing = await listAttachments(this.info.id, this.password);
      if (this.destroyed) return;
      this.panel.setListing(listing);
      this.state.attachmentCount = listing.attachments.length;
      this.state.attachmentsFailed = listing.incomplete && listing.attachments.length === 0;
      const count = listing.attachments.length;
      if (listing.openPanel && count > 0 && !this.drawerSettled) {
        // Na tela cheia ou dividida, o painel que o documento pede espera a pessoa sair dela.
        if (this.aside.kept) this.aside.choose({ drawerOpen: true });
        else {
          this.setDrawer(true);
          this.panel.announceOpening();
        }
      }
      const told = this.attachmentsTold;
      this.attachmentsTold ||= count > 0;
      if (count > 0 && !told && !this.state.drawerOpen && settings().attachments.notice) {
        this.dismissNotice = toast(
          "info",
          `${this.info.name} tem ${count === 1 ? "1 anexo" : `${count} anexos`}.`,
          {
            label: "Ver anexos",
            run: () => {
              this.host.activate(this);
              this.setDrawer(true);
            },
          },
        );
      }
    } catch (error) {
      if (this.destroyed) return;
      const failure: IpcFailure = toFailure(error);
      this.panel.setFailure(failure);
      this.state.attachmentsFailed = true;
    }
    this.host.changed(this);
  }

  /** Lê as assinaturas do arquivo como ele está gravado — e de novo a cada gravação. */
  private loadSignatures(): void {
    const reading = listSignatures(this.info.id, this.password).catch(
      (): SignatureReading => "unreadable",
    );
    this.signatures = reading;
    this.verification = null;
    void reading.then((listing) => {
      if (this.destroyed || this.signatures !== reading) return;
      this.state.signed = listing !== "unreadable" && listing.signatures.length > 0;
      this.signatureNotice.show(listing);
      this.host.changed(this);
    });
  }

  private async signedState(): Promise<SignedState> {
    const listing = await this.signatures;
    if (listing === "unreadable") return "unknown";
    return listing.signatures.length > 0 ? "signed" : "unsigned";
  }

  async showSignatures(): Promise<void> {
    const listing = await this.signatures;
    if (listing !== "unreadable")
      showSignatures(this.info.name, listing, () => this.verifiedSignatures());
  }

  /** Confere uma vez, e de novo só se falhou ou se o arquivo foi gravado. */
  private verifiedSignatures(): Promise<VerifiedListing> {
    if (this.verification) return this.verification;
    const running = verifySignatures(this.info.id, this.password);
    this.verification = running;
    const isCurrent = (): boolean => !this.destroyed && this.verification === running;
    running.then(
      (verified) => {
        if (isCurrent()) this.signatureNotice.showVerified(verified);
      },
      () => {
        if (isCurrent()) this.verification = null;
      },
    );
    return running;
  }

  private showLoadError(error: unknown): void {
    this.announce();
    this.loadingNote.remove();
    this.state.loaded = false;
    this.host.changed(this);
    const invalid = error instanceof pdfjsLib.InvalidPDFException;
    const message = invalid
      ? "O arquivo está danificado ou não é um PDF válido."
      : isIpcFailure(error)
        ? toFailure(error).message
        : "Não foi possível abrir este documento.";
    this.failure = message;
    const pages = [...this.container.childNodes];
    this.retry = (): void => {
      this.retry = () => undefined;
      this.failure = null;
      this.container.replaceChildren(...pages);
      this.container.after(this.loadingNote);
      this.focus();
      this.loading = this.fetchAndShow();
    };
    this.container.replaceChildren(
      el("div", { class: "load-error", attrs: { role: "alert" } }, [
        el("span", { class: "empty-icon" }, [icon("alert", 30)]),
        el("strong", { text: "Não foi possível abrir" }),
        el("p", { text: message }),
        el("div", { class: "load-error-actions" }, [
          // O arquivo que o Rust não leu pode voltar com a unidade; o PDF danificado, não.
          isIpcFailure(error)
            ? button({
                label: "Tentar de novo",
                variant: "primary",
                onClick: () => this.retry(),
              })
            : null,
          button({ label: "Fechar aba", variant: "soft", onClick: () => this.host.close(this) }),
        ]),
      ]),
    );
  }

  /** Conta ao Rust, uma vez, que o documento não travou o app (vide `src-tauri/src/session.rs`). */
  private announce(): void {
    if (!this.unannounced || this.destroyed) return;
    this.unannounced = false;
    void documentShown(this.info.id).catch(() => undefined);
  }

  private reachedScreen(): void {
    this.memory.resume();
    this.host.appeared(this);
  }

  /** A aba saiu da tela. O documento já lido não trava mais nada, mesmo sem ter sido desenhado. */
  private leftScreen(): void {
    if (this.state.loaded) this.announce();
  }

  /** Como a aba está, para retomar noutro dia; `null` enquanto o documento não apareceu. */
  private readingView(): ReadingView | null {
    const { place } = this.navigation;
    if (this.destroyed || !place) return null;
    const { rotation } = this.state;
    // O que a apresentação e a tela cheia ou dividida mudam vale só enquanto elas duram.
    const { scaleValue, scrollMode, spreadMode } = this.presented.readingModes;
    const { drawerOpen } = this.aside.kept ?? this.state;
    return {
      page: place.page,
      left: Math.round(place.left),
      top: Math.round(place.top),
      zoom: scaleValue,
      rotation,
      scrollMode: modeName(SCROLL_MODES, scrollMode),
      spreadMode: modeName(SPREAD_MODES, spreadMode),
      sidebar: this.sidebarWanted,
      drawer: drawerOpen,
    };
  }

  // ── Eventos do pdf.js ─────────────────────────────────────────────────────

  private wireEvents(): void {
    const bus = this.eventBus;
    // O pdf.js começa cada documento com os modos dele, e só os aceita a partir daqui.
    bus.on("pagesinit", () => {
      const { scrollMode, spreadMode, rotation } = this.state;
      this.viewer.scrollMode = scrollMode;
      this.viewer.spreadMode = spreadMode;
      this.viewer.pagesRotation = rotation;
      this.fit.apply();
      this.scroll.toStart();
      this.memory.resume();
    });
    // Rolagem, zoom e giro.
    bus.on("updateviewarea", () => {
      this.memory.changed();
      this.host.scrolled(this, this.fit.adjusting || this.memory.arriving);
    });
    bus.on("pagechanging", ({ pageNumber }: { pageNumber: number }) => {
      this.state.page = pageNumber;
      this.state.pageLabel = labelOf(this.pageLabels, pageNumber);
      this.sidebar?.markCurrent(pageNumber);
      this.bookmarks.setPage(pageNumber);
      this.viewChanged();
    });
    bus.on("updateviewarea", () => this.sidebar?.readingMoved());
    bus.on("scalechanging", ({ scale, presetValue }: { scale: number; presetValue?: string }) => {
      this.state.scale = scale;
      this.state.scaleValue = presetValue ?? String(scale);
      this.viewChanged();
    });
    bus.on(
      "rotationchanging",
      ({ pagesRotation, pageNumber }: { pagesRotation: number; pageNumber: number }) => {
        this.state.rotation = pagesRotation;
        this.sidebar?.setRotation(pagesRotation);
        // As páginas mudaram de altura, e a rolagem, que ficou onde estava, cairia em outra.
        this.viewer.currentPageNumber = pageNumber;
        this.viewChanged();
      },
    );
    bus.on("scrollmodechanged", ({ mode }: { mode: number }) => {
      this.state.scrollMode = mode;
      // O pdf.js marca os outros modos com uma classe, e este não.
      this.root.classList.toggle("page-by-page", mode === viewerLib.ScrollMode.PAGE);
      this.memory.changed();
      this.host.changed(this);
    });
    bus.on("spreadmodechanged", ({ mode }: { mode: number }) => {
      this.state.spreadMode = mode;
      this.memory.changed();
      this.viewChanged();
    });
    // O pdf.js avisa quando desenha um clipe na página, não quando alguém o aciona: o gesto
    // se escuta no elemento dele.
    bus.on(
      "fileattachmentannotation",
      ({ source, filename }: { source: { container: HTMLElement }; filename: string }) => {
        const reveal = (): void => this.revealClip(source.container, filename);
        source.container.setAttribute("role", "button");
        source.container.setAttribute("aria-label", `Ver o anexo ${filename}`);
        source.container.addEventListener("click", reveal);
        source.container.addEventListener("keydown", (event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          // O foco vai para o anexo; sem isto, a mesma tecla o abriria.
          event.preventDefault();
          reveal();
        });
      },
    );

    // Seguir um `<a href>` trocaria a janela do app, e com ela iria o que não foi salvo:
    // nenhum link é seguido aqui. O de dentro do documento é do pdf.js, que o cumpre no
    // clique; o de fora vai ao Rust, que só abre http, https e mailto, no navegador do
    // sistema.
    this.container.addEventListener(
      "click",
      (event) => {
        const target = event.target as Element | null;
        const anchor = target?.closest?.("a[href]");
        if (!(anchor instanceof HTMLAnchorElement)) {
          // O pdf.js deixa sem âncora o link que não sabe seguir.
          if (target?.matches?.(".linkAnnotation")) toast("info", UNFOLLOWED);
          return;
        }
        event.preventDefault();
        if (isInternalLink(anchor)) return;
        event.stopPropagation();
        void this.openPageLink(anchor);
      },
      true,
    );
    // O botão do meio abriria outra janela, que o app recusa: o link de fora vai pelo mesmo
    // caminho do clique.
    this.container.addEventListener("auxclick", (event) => {
      const anchor = (event.target as Element | null)?.closest?.("a[href]");
      if (event.button !== 1 || !(anchor instanceof HTMLAnchorElement)) return;
      event.preventDefault();
      if (!isInternalLink(anchor)) void this.openPageLink(anchor);
    });
    // Quem começou a ler com o mouse dispensa o convite, que cobre a página: o número continua
    // no botão "Anexos". Pelo teclado ele fica, porque é também por ali que se chega a ele.
    for (const type of ["wheel", "pointerdown"]) {
      this.container.addEventListener(type, () => this.withdrawNotice(), { passive: true });
    }
  }

  private withdrawNotice(): void {
    this.dismissNotice?.();
    this.dismissNotice = null;
  }

  /** Mudou a página, o tamanho dela ou o da área em que ela está. */
  private viewChanged(): void {
    this.state.fillsWidth = this.fit.fillsWidth;
    this.host.changed(this);
  }

  private async openPageLink(link: HTMLAnchorElement): Promise<void> {
    const { href } = link;
    await this.openLink(href, this.pdf ? await linkText(this.pdf, link) : "");
  }

  private async openLink(url: string, label: string): Promise<void> {
    try {
      await openExternalLink(url, label);
    } catch (error) {
      toast("warning", toFailure(error).message);
    }
  }

  /** A aba veio para a tela, saiu dela, ou passou o uso à do lado. */
  setPlace(place: Place): void {
    if (place === this.place) return;
    this.place = place;
    const active = place === "active";
    this.root.classList.toggle("active", active);
    this.root.classList.toggle("beside", place === "beside");
    if (!active) this.picking?.abort();
    this.annotator.setActive(active);
    this.foreground.set(place !== "hidden");
    if (place !== "hidden") this.search.resume();
  }

  // ── Comandos da barra ─────────────────────────────────────────────────────

  goToPage(page: number): void {
    if (!this.state.loaded || !Number.isFinite(page)) return;
    const clamped = Math.min(Math.max(1, Math.round(page)), this.state.pages);
    if (clamped !== this.state.page) this.navigation.leave();
    this.viewer.currentPageNumber = clamped;
    if (clamped === 1) this.scroll.toStart();
    this.sayPage();
  }

  /**
   * Vai à página pelo número que o documento lhe dá ("iii") ou, na falta dele, pela posição.
   * Devolve `false`, sem sair do lugar, quando o texto não indica página nenhuma.
   */
  goToLabel(text: string): boolean {
    const { page: here, pages } = this.state;
    const page = pageFromText(text, this.pageLabels, pages, here);
    if (page === null) return false;
    this.goToPage(page);
    return true;
  }

  /** Volta ao ponto de leitura de antes do último salto: link, sumário, página ou busca. */
  goBack(): void {
    this.navigation.back();
  }

  goForward(): void {
    this.navigation.forward();
  }

  nextPage(): void {
    this.viewer.nextPage();
    this.sayPage();
  }

  previousPage(): void {
    if (this.viewer.previousPage() && this.state.page === 1) this.scroll.toStart();
    this.sayPage();
  }

  /** Só a página que alguém pediu: a que passa enquanto se rola interromperia a leitura. */
  private sayPage(): void {
    announce(() => spokenPage(this.pageLabels, this.state.page, this.state.pages));
  }

  zoomIn(): void {
    this.viewer.increaseScale();
  }

  zoomOut(): void {
    this.viewer.decreaseScale();
  }

  setScale(value: string): void {
    this.state.scaleValue = value;
    this.fit.apply();
  }

  rotate(delta: 90 | -90): void {
    this.viewer.pagesRotation = (this.viewer.pagesRotation + delta + 360) % 360;
  }

  setScrollMode(mode: number): void {
    this.viewer.scrollMode = mode;
  }

  setSpreadMode(mode: number): void {
    this.viewer.spreadMode = mode;
  }

  // ── Ferramentas do mouse ──────────────────────────────────────────────────

  /** Troca o que o mouse faz na página; a anotação, que é a terceira coisa, se fecha. */
  usePointer(pointer: Pointer): void {
    this.picking?.abort();
    if (this.state.annotating) this.closeAnnotations();
    this.setPointer(pointer);
    this.host.changed(this);
  }

  private setPointer(pointer: Pointer): void {
    this.state.pointer = pointer;
    this.hand.set(pointer === "hand");
  }

  /** A mão vale enquanto a tecla está apertada, sem mudar a ferramenta em uso. */
  holdHand(): void {
    this.hand.hold();
  }

  releaseHand(): boolean {
    return this.hand.release();
  }

  /** Deixa o que o mouse estava fazendo na página; `false` se era só ler. */
  dropTool(): boolean {
    if (this.state.pointer === "select") return false;
    this.usePointer("select");
    return true;
  }

  async zoomToArea(): Promise<void> {
    const area = await this.pickArea({ hint: "Arraste sobre a área a ampliar. Esc desiste." });
    if (area) this.gestures.zoomTo(area);
  }

  /** Copia como imagem a área que a pessoa marcar. */
  async copyRegion(): Promise<void> {
    const { page } = this.state;
    const area = await this.pickArea({
      hint: "Arraste sobre a região a copiar. Enter copia a página inteira; Esc desiste.",
      whole: () => this.viewer.getPageView(page - 1)?.div.getBoundingClientRect() ?? null,
    });
    if (area && this.pdf) await copyRegion(this.pdf, this.viewer, area);
  }

  /** Espera a pessoa marcar uma área; outro pedido, outra ferramenta ou outra aba o encerram. */
  private async pickArea(request: AreaRequest): Promise<DOMRect | null> {
    this.picking?.abort();
    if (this.state.annotating) this.closeAnnotations();
    const picking = new AbortController();
    this.picking = picking;
    this.focus();
    const leaving = [picking.signal, this.lifetime.signal, await this.foreground.arrival()];
    try {
      return await pickArea(this.container, request, AbortSignal.any(leaving));
    } finally {
      if (this.picking === picking) this.picking = null;
    }
  }

  find(query: string, options: { again: boolean; previous: boolean }): void {
    this.withSearch(() => this.search.run(query, options));
  }

  /** Procura `term` e vai à primeira ocorrência; serve à aba que ainda está carregando. */
  findFromStart(term: Term): void {
    this.withSearch(() => this.search.runFromStart(term));
  }

  /** Encerra a busca, e a leitura segue da ocorrência em destaque. */
  leaveFind(): void {
    // Com uma ferramenta de anotar, o texto selecionado é o que ela vai marcar.
    const place = this.state.annotating ? null : foundPlace(this.container);
    // O campo some em seguida, e o foco não pode sumir com ele.
    this.focus();
    // O pdf.js tira o destaque um instante depois, e refaz o texto ao tirá-lo.
    if (place) this.eventBus.on("updatetextlayermatches", () => landOn(place), { once: true });
    this.withSearch(() => this.search.clear());
  }

  setFindOption(name: keyof FindOptions, value: boolean): void {
    this.search.setOption(name, value);
  }

  /** Faz `change` na busca, e a barra lateral mostra as ocorrências enquanto houver uma. */
  private withSearch(change: () => void): void {
    const before = this.search.state.status === "idle";
    change();
    const after = this.search.state.status === "idle";
    if (after && !before) this.sidebar?.searchCleared();
    // No documento digitalizado não há o que listar, e a barra diz isso.
    else if (before && !after && this.state.hasText !== false) this.sidebar?.searchStarted();
  }

  private goToMatch(index: number): void {
    const match = this.search.results.at(index);
    if (match && match.page + 1 !== this.state.page) this.navigation.leave();
    this.search.goTo(index);
  }

  /** Abre a barra lateral na lista de ocorrências, ou a fecha, se é a lista que está à vista. */
  toggleMatches(): void {
    const shown = this.state.sidebarShown && this.state.sidebarSection === MATCHES;
    if (!shown) this.sidebar?.sections.show(MATCHES);
    this.setSidebar(!shown);
  }

  /** Leva o foco à lista de ocorrências, se houver alguma. */
  focusMatches(): void {
    if (this.search.results.total === 0) return;
    if (!this.state.sidebarShown) this.setSidebar(true);
    this.sidebar?.focusMatches();
  }

  /** O número que o documento dá à página ou, na falta dele, o da posição. */
  pageName(page: number): string {
    return labelOf(this.pageLabels, page) ?? String(page);
  }

  // ── Marcadores ────────────────────────────────────────────────────────────

  /** Marca a página em leitura ou tira o marcador dela. */
  toggleBookmark(): void {
    if (this.state.loaded) void this.bookmarks.toggle();
  }

  /** O que o app lembrava da leitura foi apagado. */
  async historyChanged(): Promise<void> {
    await this.bookmarks.historyChanged();
  }

  private renderBookmarked(): void {
    // Ao nascer, a lista avisa antes de a aba a ter.
    const bookmarked = this.bookmarks?.has(this.state.page) === true;
    if (bookmarked === this.state.bookmarked) return;
    this.state.bookmarked = bookmarked;
    this.host.changed(this);
  }

  // ── Anotações ─────────────────────────────────────────────────────────────

  /** Abre a barra de anotação ou a fecha; aberta pelo teclado, o foco vai para ela. */
  toggleAnnotations({ byKeyboard = false } = {}): void {
    if (this.state.annotating) {
      this.closeAnnotations();
      return;
    }
    void this.annotator.toggle();
    if (byKeyboard && this.state.annotating) this.annotationBar.focus();
  }

  /**
   * Põe no documento o que ainda se escreve ou desenha nele, e os totais que dependem disso;
   * `null` quando não sobra nada a esperar.
   */
  private finishEditing(): Promise<void> | null {
    const editing = [this.annotator.finish(), this.calculator.finish()].filter(
      (one) => one !== null,
    );
    return editing.length === 0 ? null : Promise.all(editing).then(() => undefined);
  }

  private closeAnnotations(): void {
    this.focus();
    this.annotator.close();
  }

  /** O atalho de realçar: a seleção, se houver, ou a ferramenta para fazê-la. */
  highlight(): void {
    if (this.annotator.hasTextSelection) void this.annotator.highlight();
    else void this.annotator.use("highlight");
  }

  private renderAnnotations(): void {
    this.state.annotating = this.annotator.state.tool !== null;
    if (this.state.annotating) {
      this.picking?.abort();
      this.setPointer("select");
    }
    this.annotationBar.render(this.annotator.state, { textless: this.state.hasText === false });
    this.host.changed(this);
  }

  /** Copia o texto do documento inteiro, inclusive o das páginas ainda não desenhadas. */
  async copyAll(): Promise<void> {
    if (this.pdf) await copyDocumentText(this.pdf, this.root);
  }

  /** Grava o texto do documento inteiro num arquivo, onde a pessoa escolher. */
  async exportText(): Promise<void> {
    if (this.pdf) await exportDocumentText(this.pdf, this.info.id, this.root);
  }

  // ── Painéis e tela cheia ──────────────────────────────────────────────────

  setImmersive(on: boolean): void {
    this.setAside("immersive", on);
  }

  /** A aba é uma das duas da tela dividida, ou deixou de ser. */
  setDivided(on: boolean): void {
    this.root.classList.toggle("divided", on);
    this.setAside("divided", on);
  }

  /**
   * Na tela cheia e na dividida os painéis saem da frente, e depois voltam como estavam — a menos
   * que a pessoa os tenha aberto ou fechado durante: aí ficam como ela deixou.
   */
  private setAside(occasion: Occasion, on: boolean): void {
    if (on === this.aside.during(occasion)) return;
    if (on) {
      this.aside.start(occasion, this.state);
      Object.assign(this.state, { sidebarOpen: false, drawerOpen: false });
    } else {
      Object.assign(this.state, this.aside.end(occasion));
    }
    this.applyLayout();
  }

  /** Mostra uma página por vez, inteira, e nada além dela; desligado, volta à leitura. */
  setPresenting(on: boolean): void {
    if (on) {
      this.usePointer("select");
      this.state.sidebarOpen = false;
      this.state.drawerOpen = false;
      this.applyLayout();
    }
    this.presented.set(on);
  }

  setSidebar(open: boolean): void {
    this.state.sidebarOpen = open;
    this.aside.choose({ sidebarOpen: open });
    this.sidebarWanted = open;
    this.memory.changed();
    // Onde só cabe um painel, pedir a barra lateral fecha a gaveta.
    if (open && this.onePanel) this.setDrawer(false);
    else this.applyLayout();
  }

  /** A barra entra antes de deslizar para a vista e sai do layout depois de deslizar para fora. */
  private async syncSidebar(): Promise<void> {
    if (!this.state.sidebarShown) {
      const sliding = [this.root, this.sidebarSlot].flatMap((node) => node.getAnimations());
      await Promise.allSettled(sliding.map(({ finished }) => finished));
    }
    this.sidebar?.setOpen(this.state.sidebarShown);
  }

  setDrawer(open: boolean): void {
    // Com a gaveta aberta, o convite para abri-la sobra.
    if (open) this.withdrawNotice();
    this.state.drawerOpen = open;
    this.aside.choose({ drawerOpen: open });
    this.drawerSettled = true;
    this.memory.changed();
    this.applyLayout();
  }

  /** Abre a gaveta com o anexo do clipe da página em destaque. */
  private revealClip(clip: HTMLElement, name: string): void {
    const page = Number(clip.closest<HTMLElement>("[data-page-number]")?.dataset.pageNumber);
    this.setDrawer(true);
    this.panel.reveal({ name, page });
  }

  setNightMode(on: boolean): void {
    this.state.nightMode = on;
    this.applyLayout();
  }

  /** Acompanha a largura da aba, que com a tela dividida é só uma parte da janela. */
  private fitPanels(): void {
    const width = this.root.clientWidth || window.innerWidth;
    this.root.style.setProperty("--pane-w", `${width}px`);
    this.root.classList.toggle("panels-over", width < PANELS_OVER);
    const onePanel = width <= ONE_PANEL;
    if (onePanel === this.onePanel) return;
    this.onePanel = onePanel;
    this.root.classList.toggle("one-panel", onePanel);
    this.applyLayout();
  }

  private applyLayout(): void {
    const { sidebarOpen, drawerOpen } = this.state;
    const shown = sidebarOpen && !(drawerOpen && this.onePanel);
    // O painel que se fecha com o foco dentro o devolve ao documento.
    const closing = [shown ? null : this.sidebarSlot, drawerOpen ? null : this.panel.root];
    if (closing.some((panel) => panel?.contains(document.activeElement))) this.focus();
    this.root.classList.toggle("sidebar-open", shown);
    this.root.classList.toggle("drawer-open", drawerOpen);
    if (shown !== this.state.sidebarShown) {
      this.state.sidebarShown = shown;
      void this.syncSidebar();
    }
    this.root.classList.toggle("night", this.state.nightMode);
    this.nightPhotos.setOn(this.state.nightMode);
    this.host.changed(this);
  }

  async properties(): Promise<void> {
    const { pdf, info } = this;
    const { name, path, size } = info;
    if (!pdf || size === null) return;
    const password = this.password !== null;
    // Depois da leitura, a faixa já diz o que se sabe: o que se leu, ou o que se conferiu.
    const signatures = this.signatures.then(() => this.signatureNotice.summary);
    await showProperties({ pdf, name, path, size, password, signatures });
  }

  /** Seleciona o documento inteiro, com as páginas ainda não desenhadas, e nada da casca. */
  selectAll(): void {
    this.focus();
    document.getSelection()?.selectAllChildren(this.container);
  }

  async print(): Promise<void> {
    if (!this.pdf) return;
    await this.finishEditing();
    const { page, rotation } = this.state;
    const { pdf, info, pageLabels: labels } = this;
    await printDocument({ pdf, name: info.name, page, labels, rotation });
  }

  /**
   * O documento carregado, para tirar páginas dele, já com o que se estava escrevendo ou
   * desenhando; `null` antes de ele carregar.
   */
  async openPdf(): Promise<OpenPdf | null> {
    await this.finishEditing();
    const { pdf, info, password, saver, pageLabels: labels } = this;
    const { page } = this.state;
    return pdf && { pdf, info, password, page, labels, isEdited: () => saver.differsFromFile };
  }

  async extractPages(): Promise<void> {
    const { sidebarShown, sidebarSection } = this.state;
    // A seleção que não está à vista já saiu da lembrança de quem a fez.
    const selected = sidebarShown && sidebarSection === "pages" ? this.selectedPages : [];
    const open = await this.openPdf();
    if (open) await showExtraction(open, selected);
  }

  /** As páginas selecionadas nas miniaturas. */
  private get selectedPages(): number[] {
    return this.sidebar?.selectedPages ?? [];
  }

  focus(): void {
    this.container.focus({ preventScroll: true });
  }

  /** Como a leitura está neste instante; `null` se o documento não apareceu. */
  currentReading(): ReadingView | null {
    return this.memory.now();
  }

  /** Guarda o ponto de leitura que ainda não tinha ido para o Rust. */
  rememberReading(): Promise<void> {
    return this.memory.flush();
  }

  /** Toma o lugar de `old`, que é o mesmo arquivo: o que a pessoa já disse àquela aba, e como a
   * arrumou, vale nesta. */
  inherit(old: DocumentView): void {
    const { nightMode, sidebarOpen, drawerOpen, attachmentCount } = old.state;
    this.aside.continueFrom(old.aside);
    this.setPointer(old.state.pointer);
    this.password = old.password;
    this.attachmentsTold = old.attachmentsTold;
    this.drawerSettled = old.drawerSettled;
    this.section = old.sidebar?.section ?? old.section;
    Object.assign(this.search.options, old.search.options);
    Object.assign(this.state, { nightMode, sidebarOpen, drawerOpen, attachmentCount });
    this.navigation.continueFrom(old.navigation);
    this.bookmarks.continueFrom(old.bookmarks);
    this.applyLayout();
  }

  /** Retoma a leitura onde ela ficou na aba de que esta toma o lugar. */
  continueFrom(reading: ReadingView | null): void {
    if (reading) this.memory.aim(reading);
  }

  /** Libera o pdf.js (worker, páginas, fontes) e os bytes do lado Rust. */
  async destroy(): Promise<void> {
    this.destroyed = true;
    this.memory.destroy();
    this.saver.detach();
    this.lifetime.abort();
    this.withdrawNotice();
    this.root.remove();
    this.area.destroy();
    this.calculator.destroy();
    this.fit.destroy();
    this.gestures.destroy();
    this.bookmarks.destroy();
    this.spotlight.destroy();
    this.sidebar?.destroy();
    this.panel.destroy();
    this.viewer.cleanup();
    this.viewer.setDocument(null);
    this.linkService.setDocument(null);
    // Recém-carregado, o documento ainda espera a primeira página, e soltá-lo antes dela deixa
    // no pdf.js um erro que ninguém trata. O que se lê por faixas pode já não ter de onde vir.
    if (this.pdf && this.source) {
      await Promise.race([this.pdf.getPage(1), this.source.lost]).catch(() => undefined);
    }
    // No pdf.js 6 o documento é liberado pela tarefa que o carregou: worker, páginas e
    // fontes vão juntos.
    await this.loadingTask?.destroy();
    this.pdf = null;
    void this.l10n.destroy();
    // O pdf.js guarda numa variável global o contêiner do primeiro documento aberto; vazio, ele
    // não segura as páginas nem as miniaturas.
    this.container.replaceChildren();
    this.root.replaceChildren();
  }
}

/** O que o painel de anexos diz do PDF que nem o pdf.js abriu. */
const UNREADABLE = { code: "malformed_pdf", message: "the document failed to load" };

function isIpcFailure(error: unknown): boolean {
  return error instanceof Error && "code" in error;
}
