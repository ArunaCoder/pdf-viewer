// A barra lateral do documento: as miniaturas das páginas e o sumário do PDF, e as seções que
// outras partes do app acrescentam em `sections`.

import { el } from "./dom";
import { Outline, type OutlineHost } from "./outline";
import type { PDFDocumentProxy } from "./pdfjs";
import { SidebarSections } from "./sidebar-sections";
import { sidebarResizer } from "./sidebar-width";
import { type ThumbnailHost, ThumbnailList } from "./thumbnails";

export interface SidebarHost extends ThumbnailHost, OutlineHost {}

export class Sidebar {
  readonly sections = new SidebarSections();
  readonly root = el("aside", { class: "sidebar", attrs: { "aria-label": "Navegação" } }, [
    this.sections.strip,
    this.sections.panels,
  ]);
  private thumbnails: ThumbnailList | null = null;
  private outline: Outline | null = null;
  private labels: readonly string[] = [];
  private page = 1;
  private rotation = 0;
  private destroyed = false;

  constructor(pdf: PDFDocumentProxy, host: SidebarHost) {
    this.sections.add({
      id: "pages",
      label: "Páginas",
      icon: "layers",
      create: (panel) => {
        const list = new ThumbnailList(pdf, panel, host);
        list.setLabels(this.labels);
        list.setRotation(this.rotation);
        list.markCurrent(this.page);
        panel.append(list.root);
        this.thumbnails = list;
        return list;
      },
    });
    this.sections.add({
      id: "outline",
      label: "Sumário",
      icon: "list",
      create: (panel) => {
        const outline = new Outline(pdf, host);
        outline.follow(this.page);
        panel.append(outline.root);
        this.outline = outline;
        return outline;
      },
    });
    this.root.append(sidebarResizer(this.root));
    this.root.hidden = true;
    void this.openAsAsked(pdf);
  }

  /** O documento pode pedir para abrir no sumário; quem já está nas miniaturas fica nelas. */
  private async openAsAsked(pdf: PDFDocumentProxy): Promise<void> {
    const mode = await pdf.getPageMode().catch(() => null);
    if (mode !== "UseOutlines") return;
    const outline = await pdf.getOutline().catch(() => null);
    const busy = this.root.contains(document.activeElement) || this.sections.current !== "pages";
    if (outline && !busy && !this.destroyed) this.sections.show("outline");
  }

  /** Fechada, a barra sai do layout e não desenha miniatura nem segue a página. */
  setOpen(open: boolean): void {
    this.root.hidden = !open;
    this.sections.setOpen(open);
  }

  setLabels(labels: readonly string[]): void {
    this.labels = labels;
    this.thumbnails?.setLabels(labels);
  }

  markCurrent(page: number): void {
    this.page = page;
    this.thumbnails?.markCurrent(page);
  }

  /** A leitura andou no documento, com ou sem mudar de página. */
  readingMoved(): void {
    this.outline?.follow(this.page);
  }

  setRotation(rotation: number): void {
    this.rotation = rotation;
    this.thumbnails?.setRotation(rotation);
  }

  destroy(): void {
    this.destroyed = true;
    this.sections.destroy();
  }
}
