// Uma aba de documento: o visualizador do pdf.js, a barra lateral e o painel de anexos.
//
// O pdf.js desenha e busca; o Rust lê os anexos. Os dois leem os mesmos bytes, e por isso
// a senha que o usuário dá ao pdf.js é repassada ao Rust quando o painel pede a lista.

import { AttachmentsPanel } from "./attachments";
import { askPassword, showProperties } from "./dialogs";
import { el } from "./dom";
import { formatBytes } from "./format";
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
import {
  ASSET_OPTIONS,
  type EventBus,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
  type PDFFindController,
  type PDFLinkService,
  type PDFViewer,
  pdfjsLib,
  viewerLib,
} from "./pdfjs";
import { printDocument } from "./print";
import { DocumentSaver, type SignedState } from "./saving";
import { selectionEdge } from "./select-all";
import { Sidebar } from "./sidebar";
import { SignatureNotice, type SignatureReading, showSignatures } from "./signatures";
import { button, toast } from "./ui";

export type FindStatus = "idle" | "found" | "not_found" | "wrapped" | "pending";

export interface ViewState {
  loaded: boolean;
  page: number;
  pages: number;
  scale: number;
  scaleValue: string;
  rotation: number;
  scrollMode: number;
  spreadMode: number;
  sidebarOpen: boolean;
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
  canGoBack: boolean;
  canGoForward: boolean;
  /** O rótulo da página atual (`iv`), quando o documento os tem. */
  pageLabel: string | null;
  /** Se o documento tem texto; `null` enquanto não se sabe. */
  hasText: boolean | null;
  find: { status: FindStatus; current: number; total: number };
}

export interface FindOptions {
  caseSensitive: boolean;
  entireWord: boolean;
}

export interface DocumentHost {
  openDocument(info: DocumentInfo): void;
  changed(view: DocumentView): void;
  close(view: DocumentView): void;
}

const FIND_STATUS: Record<number, FindStatus> = {
  [viewerLib.FindState.FOUND]: "found",
  [viewerLib.FindState.NOT_FOUND]: "not_found",
  [viewerLib.FindState.WRAPPED]: "wrapped",
  [viewerLib.FindState.PENDING]: "pending",
};

export class DocumentView {
  readonly root: HTMLElement;
  readonly state: ViewState;
  readonly findOptions: FindOptions = { caseSensitive: false, entireWord: false };
  readonly saver: DocumentSaver;
  private readonly container: HTMLDivElement;
  private readonly eventBus: EventBus;
  private readonly linkService: PDFLinkService;
  private readonly findController: PDFFindController;
  private readonly viewer: PDFViewer;
  private readonly panel: AttachmentsPanel;
  private readonly loadingNote: HTMLElement;
  private readonly sidebarSlot = el("div", { class: "sidebar-slot" });
  private readonly signatureNotice = new SignatureNotice(() => void this.showSignatures());
  private signatures: Promise<SignatureReading> = Promise.resolve([]);
  private loadingTask: PDFDocumentLoadingTask | null = null;
  private pdf: PDFDocumentProxy | null = null;
  private sidebar: Sidebar | null = null;
  private password: string | null = null;
  private lastQuery = "";
  private destroyed = false;
  /** Acaba com a aba: o que ainda perguntava algo sobre o documento desiste. */
  private readonly lifetime = new AbortController();
  /** Tira da tela o aviso de que há anexos. */
  private dismissNotice: (() => void) | null = null;

  constructor(
    readonly info: DocumentInfo,
    private readonly host: DocumentHost,
  ) {
    this.state = {
      loaded: false,
      page: 1,
      pages: 0,
      scale: 1,
      scaleValue: "auto",
      rotation: 0,
      scrollMode: viewerLib.ScrollMode.VERTICAL,
      spreadMode: viewerLib.SpreadMode.NONE,
      sidebarOpen: window.innerWidth >= 1100,
      drawerOpen: false,
      nightMode: false,
      attachmentCount: null,
      attachmentsFailed: false,
      modified: false,
      canSave: false,
      signed: false,
      canGoBack: false,
      canGoForward: false,
      pageLabel: null,
      hasText: null,
      find: { status: "idle", current: 0, total: 0 },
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
    this.root = el("section", { class: "workspace", dataset: { doc: String(info.id) } }, [
      this.sidebarSlot,
      el("div", { class: "viewer-wrap" }, [
        this.signatureNotice.root,
        el("div", { class: "viewer-area" }, [this.container, this.loadingNote]),
      ]),
      this.panel.root,
    ]);

    this.eventBus = new viewerLib.EventBus();
    this.linkService = new viewerLib.PDFLinkService({
      eventBus: this.eventBus,
      externalLinkTarget: viewerLib.LinkTarget.NONE,
    });
    this.findController = new viewerLib.PDFFindController({
      eventBus: this.eventBus,
      linkService: this.linkService,
      updateMatchesCountOnProgress: true,
    });
    this.viewer = new viewerLib.PDFViewer({
      container: this.container,
      viewer: viewerElement,
      eventBus: this.eventBus,
      linkService: this.linkService,
      findController: this.findController,
      removePageBorders: true,
    });
    this.linkService.setViewer(this.viewer);
    this.wireEvents();
    this.applyLayout();
  }

  // ── Carga ─────────────────────────────────────────────────────────────────

  async load(): Promise<void> {
    try {
      const bytes = await documentBytes(this.info.id);
      if (this.destroyed) return;
      const task = pdfjsLib.getDocument({ data: new Uint8Array(bytes), ...ASSET_OPTIONS });
      this.loadingTask = task;
      task.onPassword = (update: (password: string) => void, reason: number) => {
        const retry = reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD;
        void askPassword(this.info.name, retry, this.lifetime.signal).then((password) => {
          if (this.destroyed) return;
          if (password === null) {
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
      });
      this.sidebarSlot.append(this.sidebar.root);
      this.host.changed(this);
      void this.loadAttachments();
      this.loadSignatures();
    } catch (error) {
      if (this.destroyed) return;
      this.panel.setFailure(toFailure(isIpcFailure(error) ? error : UNREADABLE));
      this.showLoadError(error);
    }
  }

  private async loadAttachments(): Promise<void> {
    try {
      const listing = await listAttachments(this.info.id, this.password);
      if (this.destroyed) return;
      this.panel.setListing(listing);
      this.state.attachmentCount = listing.attachments.length;
      this.state.attachmentsFailed = listing.incomplete && listing.attachments.length === 0;
      if (listing.attachments.length > 0) {
        const count = listing.attachments.length;
        this.dismissNotice = toast(
          "info",
          `${this.info.name} tem ${count === 1 ? "1 anexo" : `${count} anexos`}.`,
          {
            label: "Ver anexos",
            run: () => this.setDrawer(true),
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
    bus.on("pagesinit", () => {
      this.viewer.currentScaleValue = this.state.scaleValue;
    });
    bus.on("pagechanging", ({ pageNumber }: { pageNumber: number }) => {
      this.state.page = pageNumber;
      this.sidebar?.markCurrent(pageNumber);
      this.host.changed(this);
    });
    bus.on("scalechanging", ({ scale, presetValue }: { scale: number; presetValue?: string }) => {
      this.state.scale = scale;
      this.state.scaleValue = presetValue ?? String(scale);
      this.host.changed(this);
    });
    bus.on("rotationchanging", ({ pagesRotation }: { pagesRotation: number }) => {
      this.state.rotation = pagesRotation;
      this.sidebar?.setRotation(pagesRotation);
      this.host.changed(this);
    });
    bus.on("scrollmodechanged", ({ mode }: { mode: number }) => {
      this.state.scrollMode = mode;
      this.host.changed(this);
    });
    bus.on("spreadmodechanged", ({ mode }: { mode: number }) => {
      this.state.spreadMode = mode;
      this.host.changed(this);
    });
    bus.on(
      "updatefindmatchescount",
      ({ matchesCount }: { matchesCount: { current: number; total: number } }) => {
        this.state.find.current = matchesCount.current;
        this.state.find.total = matchesCount.total;
        this.host.changed(this);
      },
    );
    bus.on(
      "updatefindcontrolstate",
      ({
        state,
        matchesCount,
      }: {
        state: number;
        matchesCount: { current: number; total: number };
      }) => {
        this.state.find.status = FIND_STATUS[state] ?? "idle";
        this.state.find.current = matchesCount.current;
        this.state.find.total = matchesCount.total;
        this.host.changed(this);
      },
    );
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

    // Link para fora do documento: o pdf.js o desenha como `<a href>`, e seguir o href
    // trocaria a janela do app por uma página da web. Ele é entregue ao Rust, que só abre
    // http, https e mailto, no navegador do sistema.
    this.container.addEventListener(
      "click",
      (event) => {
        const anchor = (event.target as Element | null)?.closest?.("a[href]");
        if (!(anchor instanceof HTMLAnchorElement)) return;
        const url = safeUrl(anchor.href);
        if (url === null || url.origin === window.location.origin) return;
        event.preventDefault();
        event.stopPropagation();
        void this.openLink(anchor.href);
      },
      true,
    );
    this.container.addEventListener(
      "wheel",
      (event) => {
        if (!event.ctrlKey) return;
        event.preventDefault();
        const origin = [event.clientX, event.clientY];
        if (event.deltaY < 0) this.viewer.increaseScale({ drawingDelay: 300, origin });
        else this.viewer.decreaseScale({ drawingDelay: 300, origin });
      },
      { passive: false },
    );
  }

  private async openLink(url: string): Promise<void> {
    try {
      await openExternalLink(url);
    } catch (error) {
      toast("warning", toFailure(error).message);
    }
  }

  // ── Comandos da barra ─────────────────────────────────────────────────────

  goToPage(page: number): void {
    if (!this.state.loaded) return;
    const clamped = Math.min(Math.max(1, Math.round(page)), this.state.pages);
    this.viewer.currentPageNumber = clamped;
  }

  /** Vai à página do texto digitado; `false` quando não há página assim. */
  goToLabel(text: string): boolean {
    const page = /^\d+$/.test(text) ? Number(text) : 0;
    if (page < 1 || page > this.state.pages) return false;
    this.goToPage(page);
    return true;
  }

  goBack(): void {
    // Sem histórico de leitura, `canGoBack` é sempre falso, e não há aonde voltar.
  }

  goForward(): void {
    // Idem.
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
    this.viewer.currentScaleValue = value;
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
    const trimmed = query.trim();
    if (trimmed.length === 0) {
      this.clearFind();
      return;
    }
    const again = options.again && trimmed === this.lastQuery;
    this.lastQuery = trimmed;
    this.eventBus.dispatch("find", {
      source: this,
      type: again ? "again" : "",
      query: trimmed,
      caseSensitive: this.findOptions.caseSensitive,
      entireWord: this.findOptions.entireWord,
      highlightAll: true,
      findPrevious: options.previous,
      matchDiacritics: false,
    });
  }

  clearFind(): void {
    this.lastQuery = "";
    this.eventBus.dispatch("findbarclose", { source: this });
    this.state.find = { status: "idle", current: 0, total: 0 };
    this.host.changed(this);
  }

  setSidebar(open: boolean): void {
    if (!open && this.sidebarSlot.contains(document.activeElement)) this.focus();
    this.state.sidebarOpen = open;
    this.applyLayout();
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
    this.root.classList.toggle("sidebar-open", this.state.sidebarOpen);
    this.root.classList.toggle("drawer-open", this.state.drawerOpen);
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
    await printDocument({ pdf: this.pdf, name: this.info.name, page, rotation });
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
    this.sidebar?.destroy();
    this.viewer.cleanup();
    this.viewer.setDocument(null);
    this.linkService.setDocument(null);
    // No pdf.js 6 o documento é liberado pela tarefa que o carregou: worker, páginas e
    // fontes vão juntos.
    await this.loadingTask?.destroy();
    this.pdf = null;
    this.root.remove();
  }
}

/** O que o painel de anexos diz do PDF que nem o pdf.js abriu. */
const UNREADABLE = { code: "malformed_pdf", message: "the document failed to load" };

function isIpcFailure(error: unknown): boolean {
  return error instanceof Error && "code" in error;
}

function safeUrl(href: string): URL | null {
  try {
    return new URL(href);
  } catch {
    return null;
  }
}
