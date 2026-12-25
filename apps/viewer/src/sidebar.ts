// A barra lateral do documento: as miniaturas das páginas, o sumário do PDF e as ocorrências da
// busca, e as seções que outras partes do app acrescentam em `sections`.

import { el } from "./dom";
import { FindPanel, type FindPanelHost } from "./find-panel";
import { Outline, type OutlineHost } from "./outline";
import type { PDFDocumentProxy } from "./pdfjs";
import { MATCHES, SidebarSections } from "./sidebar-sections";
import { sidebarResizer } from "./sidebar-width";
import { type ThumbnailHost, ThumbnailList } from "./thumbnails";

export interface SidebarHost extends ThumbnailHost, OutlineHost, FindPanelHost {
  /** Outra seção ficou à vista. */
  sectionChanged(id: string | null): void;
}

export class Sidebar {
  readonly sections: SidebarSections;
  readonly root: HTMLElement;
  private thumbnails: ThumbnailList | null = null;
  private outline: Outline | null = null;
  private matches: FindPanel | null = null;
  /** A seção que estava à vista antes de a busca começar. */
  private beforeSearch: string | null = null;
  private labels: readonly string[] = [];
  private page = 1;
  private rotation = 0;
  private destroyed = false;

  /** `aboveOutline` fica no alto do sumário: é o que a própria pessoa marcou no documento. */
  constructor(
    private readonly pdf: PDFDocumentProxy,
    host: SidebarHost,
    aboveOutline: HTMLElement,
  ) {
    this.sections = new SidebarSections(() => host.sectionChanged(this.sections.current));
    this.root = el("aside", { class: "sidebar-root", attrs: { "aria-label": "Navegação" } }, [
      this.sections.strip,
      this.sections.panels,
    ]);
    this.root.append(sidebarResizer(this.root));
    this.root.hidden = true;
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
        panel.append(el("div", { class: "outline-section" }, [aboveOutline, outline.root]));
        this.outline = outline;
        return outline;
      },
    });
    this.sections.add({
      id: MATCHES,
      label: "Busca",
      icon: "search",
      create: (panel) => {
        const matches = new FindPanel(host);
        panel.append(matches.root);
        this.matches = matches;
        return matches;
      },
    });
  }

  /** Com todas as seções no lugar, começa em `section`, a seção em que a pessoa já estava neste
   * documento; sem ela, quem escolhe é ele. */
  begin(section: string | null): void {
    if (section === null) void this.openAsAsked();
    else this.sections.show(section);
  }

  /** A seção em que a pessoa está. A das ocorrências só dura o que a busca durar. */
  get section(): string | null {
    const { current } = this.sections;
    return current === MATCHES ? this.beforeSearch : current;
  }

  /** O documento pode pedir para abrir no sumário; quem já está nas miniaturas fica nelas. */
  private async openAsAsked(): Promise<void> {
    const mode = await this.pdf.getPageMode().catch(() => null);
    if (mode !== "UseOutlines") return;
    const outline = await this.pdf.getOutline().catch(() => null);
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
    this.matches?.renamePages();
  }

  markCurrent(page: number): void {
    this.page = page;
    this.thumbnails?.markCurrent(page);
  }

  /** As páginas selecionadas nas miniaturas, em ordem. */
  get selectedPages(): number[] {
    return this.thumbnails?.selected ?? [];
  }

  /** A leitura andou no documento, com ou sem mudar de página. */
  readingMoved(): void {
    this.outline?.follow(this.page);
  }

  setRotation(rotation: number): void {
    this.rotation = rotation;
    this.thumbnails?.setRotation(rotation);
  }

  // ── Busca ─────────────────────────────────────────────────────────────────

  /** Uma busca começou: as ocorrências tomam o lugar do que estava à vista, até ela acabar. */
  searchStarted(): void {
    if (this.sections.current === MATCHES) return;
    this.beforeSearch = this.sections.current;
    this.sections.show(MATCHES);
  }

  /** A busca foi limpa. Quem escolheu outra seção no meio dela fica onde está. */
  searchCleared(): void {
    if (this.beforeSearch && this.sections.current === MATCHES) {
      this.sections.show(this.beforeSearch);
    }
    this.beforeSearch = null;
  }

  /** As ocorrências, ou a que está em destaque, mudaram. */
  searchChanged(): void {
    this.matches?.update();
  }

  /** Leva o foco à lista de ocorrências. */
  focusMatches(): void {
    this.sections.show(MATCHES);
    this.matches?.focus();
  }

  destroy(): void {
    this.destroyed = true;
    this.sections.destroy();
  }
}
