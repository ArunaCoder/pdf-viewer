// Uma aba de documento: o visualizador do pdf.js, a barra lateral e o painel de anexos.
//
// O pdf.js desenha e busca; o Rust lê os anexos. Os dois leem os mesmos bytes, e por isso
// a senha que o usuário dá ao pdf.js é repassada ao Rust quando o painel pede a lista.

import type { OpenPdf } from "./assembly";
import { AttachmentsPanel } from "./attachments";
import { copyDocumentText } from "./copy";
import { askPassword, showProperties } from "./dialogs";
import { DocumentFind, type FindOptions, type FindState } from "./document-find";
import { hasText } from "./document-text";
import { el } from "./dom";
import { showExtraction } from "./extract-dialog";
import { Foreground } from "./foreground";
import { type FormArea, formArea } from "./form-isolation";
import { formatBytes } from "./format";
import { Gestures } from "./gestures";
import { icon } from "./icons";
import {
  type DocumentInfo,
  documentBytes,
  type IpcFailure,
  listAttachments,
  listSignatures,
  openExternalLink,
  toFailure,
} from "./ipc";
import { linkEventBus, Navigation } from "./navigation";
import { watchPageFailures } from "./page-failures";
import { labelOf, pageFromText, usefulLabels } from "./page-labels";
import { isInternalLink } from "./page-link";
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
import { printDocument } from "./print";
import { DocumentSaver, type SignedState } from "./saving";
import { selectionEdge } from "./select-all";
import { settings } from "./settings";
import { Sidebar } from "./sidebar";
import { SignatureNotice, type SignatureReading, showSignatures } from "./signatures";
import { button, toast } from "./ui";
import { SCROLL_MODES, SPREAD_MODES } from "./view-modes";
import { ViewportFit } from "./viewport-fit";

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
  rotation: number;
  scrollMode: number;
  spreadMode: number;
  /** A barra lateral foi pedida; na janela estreita, a gaveta aberta toma o lugar dela. */
  sidebarOpen: boolean;
  /** A barra lateral está à vista. */
  sidebarShown: boolean;
  drawerOpen: boolean;
  nightMode: boolean;
  attachmentCount: number | null;
  attachmentsFailed: boolean;
  /** Há alteração que não está salva em arquivo nenhum. */
  modified: boolean;
  /** Se há o que salvar: alteração por salvar, ou que só está numa cópia. */
  canSave: boolean;
  /** O documento tem assinatura digital que o app conseguiu ler. */
  signed: boolean;
  /** `false` quando o documento parece digitalizado; `null` enquanto não se sabe. */
  hasText: boolean | null;
  find: FindState;
}

export interface DocumentHost {
  openDocument(info: DocumentInfo): void;
  changed(view: DocumentView): void;
  close(view: DocumentView): void;
  /** Traz a aba para a frente. */
  activate(view: DocumentView): void;
}

export class DocumentView {
  readonly root: HTMLElement;
  readonly state: ViewState;
  readonly findOptions: FindOptions;
  readonly saver: DocumentSaver;
  private readonly container: HTMLDivElement;
  private readonly area: FormArea;
  private readonly eventBus: EventBus;
  private readonly linkService: PDFLinkService;
  private readonly search: DocumentFind;
  private readonly viewer: PDFViewer;
  private readonly navigation: Navigation;
  private readonly fit: ViewportFit;
  private readonly gestures: Gestures;
  private readonly l10n = createL10n();
  private readonly panel: AttachmentsPanel;
  private readonly loadingNote: HTMLElement;
  private readonly sidebarSlot = el("div", { class: "sidebar-slot" });
  private readonly signatureNotice = new SignatureNotice(() => void this.showSignatures());
  private signatures: Promise<SignatureReading> = Promise.resolve([]);
  private loadingTask: PDFDocumentLoadingTask | null = null;
  private pdf: PDFDocumentProxy | null = null;
  private sidebar: Sidebar | null = null;
  private pageLabels: string[] | null = null;
  private password: string | null = null;
  private destroyed = false;
  /** Acaba com a aba: o que ainda perguntava algo sobre o documento desiste. */
  private readonly lifetime = new AbortController();
  private readonly foreground = new Foreground();
  /** A janela é estreita demais para a barra lateral e a gaveta ao mesmo tempo. */
  private readonly onePanel = window.matchMedia("(max-width: 1100px)");
  /** Tira da tela o aviso de que há anexos. */
  private dismissNotice: (() => void) | null = null;

  constructor(
    readonly info: DocumentInfo,
    private readonly host: DocumentHost,
  ) {
    this.eventBus = new viewerLib.EventBus();
    this.linkService = new viewerLib.PDFLinkService({
      eventBus: linkEventBus(this.eventBus),
      externalLinkTarget: viewerLib.LinkTarget.NONE,
    });
    this.search = new DocumentFind(this.eventBus, this.linkService, {
      visible: () => this.foreground.active,
      changed: () => this.host.changed(this),
      firstMatch: () => {
        this.setHasText(true);
        this.navigation.leave();
      },
    });
    this.findOptions = this.search.options;
    const { reading } = settings();
    this.state = {
      loaded: false,
      page: 1,
      pageLabel: null,
      pages: 0,
      canGoBack: false,
      canGoForward: false,
      scale: 1,
      scaleValue: reading.zoom,
      rotation: 0,
      scrollMode: SCROLL_MODES[reading.scrollMode],
      spreadMode: SPREAD_MODES[reading.spreadMode],
      sidebarOpen: reading.sidebar && window.innerWidth >= 1100,
      sidebarShown: false,
      drawerOpen: false,
      nightMode: reading.nightMode,
      attachmentCount: null,
      attachmentsFailed: false,
      modified: false,
      canSave: false,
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
    });
    const viewerElement = el("div", { class: "pdfViewer" });
    this.container = el(
      "div",
      { class: "viewer-container", attrs: { tabindex: "0", "aria-label": "Documento" } },
      [selectionEdge(), viewerElement, selectionEdge()],
    );
    this.loadingNote = el("div", { class: "load-note", attrs: { role: "status" } }, [
      el("span", { class: "spinner" }),
      el("span", { text: `Abrindo ${info.name} · ${formatBytes(info.size)}` }),
    ]);
    this.panel = new AttachmentsPanel(
      { documentId: info.id, openDocument: (opened) => host.openDocument(opened) },
      () => this.setDrawer(false),
    );
    this.area = formArea([this.container, this.loadingNote]);
    this.root = el("section", { class: "workspace", dataset: { doc: String(info.id) } }, [
      this.sidebarSlot,
      el("div", { class: "viewer-wrap" }, [this.signatureNotice.root, this.area.root]),
      this.panel.root,
    ]);

    this.viewer = new viewerLib.PDFViewer({
      container: this.container,
      viewer: viewerElement,
      eventBus: this.eventBus,
      linkService: this.linkService,
      findController: this.search.controller,
      imageResourcesPath: IMAGE_RESOURCES_PATH,
      l10n: this.l10n,
    });
    this.linkService.setViewer(this.viewer);
    void this.l10n.translate(this.container);
    this.fit = new ViewportFit(this.container, this.viewer, () => this.state.scaleValue);
    this.gestures = new Gestures(this.container, this.viewer);
    this.navigation = new Navigation(this.eventBus, this.linkService, this.viewer, () => {
      this.state.canGoBack = this.navigation.canGoBack;
      this.state.canGoForward = this.navigation.canGoForward;
      this.host.changed(this);
    });
    this.wireEvents();
    this.applyLayout();
    const { signal } = this.lifetime;
    this.onePanel.addEventListener("change", () => this.applyLayout(), { signal });
  }

  // ── Carga ─────────────────────────────────────────────────────────────────

  async load(): Promise<void> {
    try {
      const bytes = await documentBytes(this.info.id);
      if (this.destroyed) return;
      const task = pdfjsLib.getDocument({ data: new Uint8Array(bytes), ...OPEN_OPTIONS });
      this.loadingTask = task;
      task.onPassword = (update: (password: string) => void, reason: number) => {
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
      const pdf = await task.promise;
      if (this.destroyed) {
        void pdf.loadingTask.destroy();
        return;
      }
      this.pdf = pdf;
      this.saver.attach(pdf);
      watchPageFailures(pdf, this.viewer, this.eventBus);
      this.viewer.setDocument(pdf);
      // A primeira página ilegível falha aqui, depois de o documento já ter sido aceito.
      this.viewer.pagesPromise?.catch((error: unknown) => {
        if (!this.destroyed) this.showLoadError(error);
      });
      this.linkService.setDocument(pdf, null);
      this.state.pages = pdf.numPages;
      this.state.loaded = true;
      this.loadingNote.remove();
      this.sidebar = new Sidebar(pdf, {
        goToPage: (page) => this.goToPage(page),
        goToDestination: (dest) => void this.linkService.goToDestination(dest as string),
        openLink: (url) => void this.openLink(url),
        // O visualizador solta os dados da página, se não a estiver mostrando.
        thumbnailRendered: (pageNumber, pdfPage) =>
          this.eventBus.dispatch("thumbnailrendered", { source: this, pageNumber, pdfPage }),
      });
      this.sidebarSlot.append(this.sidebar.root);
      this.sidebar.setOpen(this.state.sidebarShown);
      this.host.changed(this);
      void this.loadAttachments();
      void this.loadPageLabels(pdf);
      void this.probeText(pdf);
      this.loadSignatures();
    } catch (error) {
      if (this.destroyed) return;
      this.panel.setFailure(toFailure(isIpcFailure(error) ? error : UNREADABLE));
      this.showLoadError(error);
    }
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
      if (listing.attachments.length > 0 && settings().attachments.notice) {
        const count = listing.attachments.length;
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
    void reading.then((signatures) => {
      if (this.destroyed || this.signatures !== reading) return;
      this.state.signed = signatures !== "unreadable" && signatures.length > 0;
      this.signatureNotice.show(signatures);
      this.host.changed(this);
    });
  }

  private async signedState(): Promise<SignedState> {
    const signatures = await this.signatures;
    if (signatures === "unreadable") return "unknown";
    return signatures.length > 0 ? "signed" : "unsigned";
  }

  async showSignatures(): Promise<void> {
    const signatures = await this.signatures;
    if (signatures !== "unreadable") showSignatures(this.info.name, signatures);
  }

  private showLoadError(error: unknown): void {
    this.loadingNote.remove();
    this.state.loaded = false;
    this.host.changed(this);
    const invalid = error instanceof pdfjsLib.InvalidPDFException;
    const message = invalid
      ? "O arquivo está danificado ou não é um PDF válido."
      : isIpcFailure(error)
        ? toFailure(error).message
        : "Não foi possível abrir este documento.";
    this.container.replaceChildren(
      el("div", { class: "load-error", attrs: { role: "alert" } }, [
        el("span", { class: "empty-icon" }, [icon("alert", 30)]),
        el("strong", { text: "Não foi possível abrir" }),
        el("p", { text: message }),
        button({ label: "Fechar aba", variant: "soft", onClick: () => this.host.close(this) }),
      ]),
    );
  }

  // ── Eventos do pdf.js ─────────────────────────────────────────────────────

  private wireEvents(): void {
    const bus = this.eventBus;
    // O pdf.js começa cada documento com os modos dele, e só os aceita a partir daqui.
    bus.on("pagesinit", () => {
      this.viewer.scrollMode = this.state.scrollMode;
      this.viewer.spreadMode = this.state.spreadMode;
      this.fit.apply();
    });
    bus.on("pagechanging", ({ pageNumber }: { pageNumber: number }) => {
      this.state.page = pageNumber;
      this.state.pageLabel = labelOf(this.pageLabels, pageNumber);
      this.sidebar?.markCurrent(pageNumber);
      this.host.changed(this);
    });
    bus.on("scalechanging", ({ scale, presetValue }: { scale: number; presetValue?: string }) => {
      this.state.scale = scale;
      this.state.scaleValue = presetValue ?? String(scale);
      this.host.changed(this);
    });
    bus.on(
      "rotationchanging",
      ({ pagesRotation, pageNumber }: { pagesRotation: number; pageNumber: number }) => {
        this.state.rotation = pagesRotation;
        this.sidebar?.setRotation(pagesRotation);
        // As páginas mudaram de altura, e a rolagem, que ficou onde estava, cairia em outra.
        this.viewer.currentPageNumber = pageNumber;
        this.host.changed(this);
      },
    );
    bus.on("scrollmodechanged", ({ mode }: { mode: number }) => {
      this.state.scrollMode = mode;
      // O pdf.js marca os outros modos com uma classe, e este não.
      this.root.classList.toggle("page-by-page", mode === viewerLib.ScrollMode.PAGE);
      this.host.changed(this);
    });
    bus.on("spreadmodechanged", ({ mode }: { mode: number }) => {
      this.state.spreadMode = mode;
      this.host.changed(this);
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
        const anchor = (event.target as Element | null)?.closest?.("a[href]");
        if (!(anchor instanceof HTMLAnchorElement)) return;
        event.preventDefault();
        if (isInternalLink(anchor)) return;
        event.stopPropagation();
        void this.openLink(anchor.href);
      },
      true,
    );
  }

  private async openLink(url: string): Promise<void> {
    try {
      await openExternalLink(url);
    } catch (error) {
      toast("warning", toFailure(error).message);
    }
  }

  /** A aba veio para a frente ou saiu dela. */
  setShown(shown: boolean): void {
    this.root.classList.toggle("active", shown);
    this.foreground.set(shown);
    if (shown) this.search.resume();
  }

  // ── Comandos da barra ─────────────────────────────────────────────────────

  goToPage(page: number): void {
    if (!this.state.loaded || !Number.isFinite(page)) return;
    const clamped = Math.min(Math.max(1, Math.round(page)), this.state.pages);
    if (clamped !== this.state.page) this.navigation.leave();
    this.viewer.currentPageNumber = clamped;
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
  }

  previousPage(): void {
    this.viewer.previousPage();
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

  find(query: string, options: { again: boolean; previous: boolean }): void {
    this.search.run(query, options);
  }

  clearFind(): void {
    this.search.clear();
  }

  /** Copia o texto do documento inteiro, inclusive o das páginas ainda não desenhadas. */
  async copyAll(): Promise<void> {
    if (this.pdf) await copyDocumentText(this.pdf, this.root);
  }

  setSidebar(open: boolean): void {
    this.state.sidebarOpen = open;
    // Onde só cabe um painel, pedir a barra lateral fecha a gaveta.
    if (open && this.onePanel.matches) this.setDrawer(false);
    else this.applyLayout();
  }

  /** A barra entra antes de deslizar para a vista e sai do layout depois de deslizar para fora. */
  private async syncSidebar(): Promise<void> {
    if (!this.state.sidebarShown) {
      await Promise.allSettled(this.root.getAnimations().map(({ finished }) => finished));
    }
    this.sidebar?.setOpen(this.state.sidebarShown);
  }

  setDrawer(open: boolean): void {
    // O painel que se fecha com o foco dentro o devolve ao documento.
    if (!open && this.panel.root.contains(document.activeElement)) this.focus();
    // Com a gaveta aberta, o convite para abri-la sobra.
    if (open) this.dismissNotice?.();
    this.state.drawerOpen = open;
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

  private applyLayout(): void {
    const { sidebarOpen, drawerOpen } = this.state;
    const shown = sidebarOpen && !(drawerOpen && this.onePanel.matches);
    if (!shown && this.sidebarSlot.contains(document.activeElement)) this.focus();
    this.root.classList.toggle("sidebar-open", shown);
    this.root.classList.toggle("drawer-open", drawerOpen);
    if (shown !== this.state.sidebarShown) {
      this.state.sidebarShown = shown;
      void this.syncSidebar();
    }
    this.root.classList.toggle("night", this.state.nightMode);
    this.host.changed(this);
  }

  async properties(): Promise<void> {
    if (this.pdf) await showProperties(this.pdf, this.info.name, this.info.path, this.info.size);
  }

  /** Seleciona o documento inteiro, com as páginas ainda não desenhadas, e nada da casca. */
  selectAll(): void {
    this.focus();
    document.getSelection()?.selectAllChildren(this.container);
  }

  async print(): Promise<void> {
    if (!this.pdf) return;
    const { page, rotation } = this.state;
    const { pdf, info, pageLabels: labels } = this;
    await printDocument({ pdf, name: info.name, page, labels, rotation });
  }

  /** O documento carregado, para tirar páginas dele; `null` antes de ele carregar. */
  get openPdf(): OpenPdf | null {
    const { pdf, info, password, pageLabels: labels } = this;
    return pdf && { pdf, info, password, page: this.state.page, labels };
  }

  extractPages(): void {
    const { openPdf } = this;
    if (openPdf) void showExtraction(openPdf);
  }

  focus(): void {
    this.container.focus({ preventScroll: true });
  }

  /** Libera o pdf.js (worker, páginas, fontes) e os bytes do lado Rust. */
  async destroy(): Promise<void> {
    this.destroyed = true;
    this.saver.detach();
    this.lifetime.abort();
    this.dismissNotice?.();
    this.root.remove();
    this.area.destroy();
    this.fit.destroy();
    this.gestures.destroy();
    this.sidebar?.destroy();
    this.viewer.cleanup();
    this.viewer.setDocument(null);
    this.linkService.setDocument(null);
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
