// As miniaturas das páginas.
//
// Só as que estão à vista são desenhadas, uma de cada vez, para não disputar o worker com a
// página em leitura; das que saíram de vista ficam as mais recentes. Num processo digitalizado
// cada página pesa alguns MB, e guardar todas esgotaria a memória.

import { el } from "./dom";
import { type ListShape, listTarget } from "./list-keys";
import { sparedPhotos } from "./night-photos";
import { PageSelection } from "./page-selection";
import type { PDFDocumentProxy, PDFPageProxy } from "./pdfjs";
import { comboOf } from "./shortcuts";
import { button } from "./ui";

const THUMB_WIDTH = 148;
/** Quantas miniaturas desenhadas ficam na memória, contando as que estão à vista. */
const MAX_DRAWN = 60;
/** Quanto antes de aparecer a miniatura começa a ser desenhada. */
const AHEAD = "400px 0px";

export interface ThumbnailHost {
  goToPage(page: number): void;
  /** Tira do documento as páginas selecionadas. */
  extractPages(): void;
  /** A miniatura foi desenhada, e os dados da página já podem ser soltos. */
  thumbnailRendered(pageNumber: number, page: PDFPageProxy): void;
}

interface Thumbnail {
  readonly item: HTMLButtonElement;
  readonly frame: HTMLElement;
  readonly label: HTMLElement;
}

export class ThumbnailList {
  private readonly list = el("div", {
    class: "thumb-list",
    attrs: { role: "listbox", "aria-label": "Páginas", "aria-multiselectable": "true" },
    on: { keydown: (event) => this.onKey(event) },
  });
  private readonly count = el("span", { class: "thumb-count", attrs: { role: "status" } });
  private readonly actions = el("div", { class: "thumb-actions" }, [
    button({
      label: "Extrair…",
      size: "sm",
      variant: "primary",
      title: "Extrair as páginas selecionadas",
      onClick: () => this.host.extractPages(),
    }),
    button({
      icon: "x",
      size: "sm",
      title: "Desfazer a seleção",
      onClick: () => {
        this.clearSelection();
        this.thumbs[this.current - 1]?.item.focus();
      },
    }),
  ]);
  readonly root = el("div", { class: "thumbs" }, [
    this.list,
    el("div", { class: "thumb-bar" }, [this.count, this.actions]),
  ]);
  private readonly selection = new PageSelection();
  private readonly thumbs: Thumbnail[];
  private readonly observer: IntersectionObserver;
  /** As páginas à vista. */
  private readonly wanted = new Set<number>();
  /** As páginas desenhadas, da mais antiga para a mais recente. */
  private readonly drawn = new Set<number>();
  private drawing = false;
  private rotation = 0;
  private current = 1;
  private shown = false;
  private destroyed = false;

  /** `scroller` é o elemento que rola a lista. */
  constructor(
    private readonly pdf: PDFDocumentProxy,
    private readonly scroller: HTMLElement,
    private readonly host: ThumbnailHost,
  ) {
    this.observer = new IntersectionObserver((entries) => this.onIntersection(entries), {
      root: scroller,
      rootMargin: AHEAD,
    });
    this.thumbs = Array.from({ length: pdf.numPages }, (_, index) => this.build(index + 1));
    this.list.append(...this.thumbs.map(({ item }) => item));
    for (const { item } of this.thumbs) this.observer.observe(item);
    this.markCurrent(1);
    this.showSelection();
    void this.matchFirstPage();
  }

  private build(page: number): Thumbnail {
    const frame = el("div", { class: "thumb-frame" });
    const label = el("span", { class: "thumb-label", text: String(page) });
    const item = el(
      "button",
      {
        class: "thumb",
        dataset: { page: String(page) },
        attrs: {
          type: "button",
          role: "option",
          tabindex: "-1",
          "aria-label": `Página ${page}`,
          "aria-selected": "false",
        },
        on: { click: (event) => this.onClick(event, page) },
      },
      [frame, label],
    );
    return { item, frame, label };
  }

  /** Mostra os rótulos do documento no lugar das posições. */
  setLabels(labels: readonly string[]): void {
    this.thumbs.forEach(({ item, label }, index) => {
      const own = labels[index];
      if (!own) return;
      label.textContent = own;
      item.setAttribute("aria-label", `Página ${own}, ${index + 1} de ${this.thumbs.length}`);
    });
  }

  /** Destaca a página atual e a traz para a área visível. */
  markCurrent(page: number): void {
    const before = this.thumbs[this.current - 1]?.item;
    const now = this.thumbs[page - 1]?.item;
    this.current = page;
    if (before && before !== now) {
      before.classList.remove("current");
      before.removeAttribute("aria-current");
      before.tabIndex = -1;
    }
    if (!now) return;
    now.classList.add("current");
    now.setAttribute("aria-current", "page");
    now.tabIndex = 0;
    if (this.shown) now.scrollIntoView({ block: "nearest" });
  }

  // ── Seleção ───────────────────────────────────────────────────────────────

  /** As páginas selecionadas, em ordem. */
  get selected(): number[] {
    return this.selection.pages;
  }

  private onClick(event: MouseEvent, page: number): void {
    if (event.shiftKey) this.selection.extendTo(page);
    else if (event.ctrlKey) this.selection.toggle(page);
    else {
      this.selection.clear(page);
      this.host.goToPage(page);
    }
    this.showSelection();
  }

  private clearSelection(): void {
    this.selection.clear();
    this.showSelection();
  }

  private showSelection(): void {
    this.thumbs.forEach(({ item }, index) => {
      item.setAttribute("aria-selected", String(this.selection.has(index + 1)));
    });
    const { size } = this.selection;
    this.root.classList.toggle("selecting", size > 0);
    this.actions.hidden = size === 0;
    const ending = size === 1 ? "selecionada" : "selecionadas";
    this.count.textContent = size === 0 ? "" : `${size} ${ending}`;
  }

  /** A lista apareceu ou sumiu; ao aparecer, alcança a página atual. */
  setShown(shown: boolean): void {
    this.shown = shown;
    if (shown) this.thumbs[this.current - 1]?.item.scrollIntoView({ block: "nearest" });
  }

  /** As miniaturas acompanham a rotação do documento. */
  setRotation(rotation: number): void {
    if (rotation === this.rotation) return;
    this.rotation = rotation;
    for (const page of [...this.drawn]) this.release(page);
    for (const { frame } of this.thumbs) frame.style.aspectRatio = "";
    void this.matchFirstPage();
    void this.draw();
  }

  destroy(): void {
    this.destroyed = true;
    this.observer.disconnect();
    this.wanted.clear();
    for (const page of [...this.drawn]) this.release(page);
  }

  /**
   * As setas andam pelas miniaturas, e com Shift selecionam o caminho; Enter e espaço, que são do
   * botão, vão à página.
   */
  private onKey(event: KeyboardEvent): void {
    const from = this.thumbs.findIndex(({ item }) => item === event.target);
    if (from < 0 || !(this.select(comboOf(event), from + 1) || this.walk(event, from))) return;
    event.preventDefault();
    event.stopPropagation();
  }

  /** O que `combo` faz com a seleção, com o foco em `page`; `false` se não faz nada. */
  private select(combo: string, page: number): boolean {
    if (combo === "ctrl+space") this.selection.toggle(page);
    else if (combo === "shift+space") this.selection.extendTo(page);
    else if (combo === "ctrl+a") this.selection.all(this.thumbs.length);
    else if (combo === "escape" && this.selection.size > 0) this.selection.clear();
    else return false;
    this.showSelection();
    return true;
  }

  private walk(event: KeyboardEvent, from: number): boolean {
    if (event.ctrlKey || event.altKey || event.metaKey) return false;
    const target = listTarget(event.key, from, this.shape());
    if (target === null) return false;
    this.thumbs[target]?.item.focus();
    if (event.shiftKey) {
      if (this.selection.size === 0) this.selection.clear(from + 1);
      this.selection.extendTo(target + 1);
      this.showSelection();
    }
    return true;
  }

  /** Quantas miniaturas há lado a lado e quantas cabem numa tela, com a barra como está. */
  private shape(): ListShape {
    const count = this.thumbs.length;
    const [first] = this.thumbs;
    if (!first) return { count, screen: 1 };
    const { offsetTop, offsetHeight } = first.item;
    const secondRow = this.thumbs.findIndex(({ item }) => item.offsetTop !== offsetTop);
    const columns = secondRow < 0 ? count : secondRow;
    const rows = Math.floor(this.scroller.clientHeight / Math.max(1, offsetHeight));
    return { count, columns, screen: rows * columns };
  }

  // ── Desenho ───────────────────────────────────────────────────────────────

  private onIntersection(entries: IntersectionObserverEntry[]): void {
    for (const { target, isIntersecting } of entries) {
      const page = Number((target as HTMLElement).dataset.page);
      if (isIntersecting) this.wanted.add(page);
      else this.wanted.delete(page);
    }
    void this.draw();
  }

  /** Antes de desenhada, a miniatura tem a proporção da primeira página, e a lista não pula. */
  private async matchFirstPage(): Promise<void> {
    try {
      const page = await this.pdf.getPage(1);
      const { width, height } = this.viewportOf(page, 1);
      this.root.style.setProperty("--thumb-ratio", `${width} / ${height}`);
    } catch {
      // Sem a primeira página fica a proporção do estilo.
    }
  }

  private async draw(): Promise<void> {
    if (this.drawing) return;
    this.drawing = true;
    try {
      for (let page = this.next(); page !== null; page = this.next()) {
        await this.drawOne(page);
        this.releaseOldest();
      }
    } finally {
      this.drawing = false;
    }
  }

  private next(): number | null {
    if (this.destroyed) return null;
    for (const page of this.wanted) if (!this.drawn.has(page)) return page;
    return null;
  }

  private async drawOne(pageNumber: number): Promise<void> {
    const frame = this.thumbs[pageNumber - 1]?.frame;
    this.drawn.add(pageNumber);
    if (!frame) return;
    const { rotation } = this;
    try {
      const page = await this.pdf.getPage(pageNumber);
      const ratio = window.devicePixelRatio || 1;
      const viewport = this.viewportOf(page, ratio);
      const canvas = el("canvas");
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      await page.render({ canvas, viewport, recordImages: true }).promise;
      const photos = sparedPhotos(page, canvas);
      this.host.thumbnailRendered(pageNumber, page);
      // Girou ou fechou enquanto desenhava: este desenho já não serve.
      if (this.destroyed || rotation !== this.rotation) return;
      frame.style.aspectRatio = `${canvas.width} / ${canvas.height}`;
      frame.replaceChildren(canvas, ...photos);
      frame.classList.add("ready");
    } catch {
      // Página que não desenha fica com o quadro vazio; o visualizador mostra o erro dela.
    }
  }

  /** A página na largura da miniatura, vezes `ratio`. */
  private viewportOf(page: PDFPageProxy, ratio: number) {
    const rotation = page.rotate + this.rotation;
    const { width } = page.getViewport({ scale: 1, rotation });
    return page.getViewport({ scale: (THUMB_WIDTH / width) * ratio, rotation });
  }

  private releaseOldest(): void {
    for (const page of this.drawn) {
      if (this.drawn.size <= MAX_DRAWN) return;
      if (!this.wanted.has(page)) this.release(page);
    }
  }

  private release(page: number): void {
    this.drawn.delete(page);
    const frame = this.thumbs[page - 1]?.frame;
    frame?.classList.remove("ready");
    for (const canvas of frame?.querySelectorAll("canvas") ?? []) {
      // Zerar a tela devolve a memória dela na hora, sem esperar a coleta de lixo.
      canvas.width = 0;
      canvas.height = 0;
      canvas.remove();
    }
  }
}
