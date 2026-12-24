// A barra lateral do documento: miniaturas das páginas e o sumário (outline) do PDF.

import { el } from "./dom";
import { icon } from "./icons";
import type { PDFDocumentProxy } from "./pdfjs";
import { type ThumbnailHost, ThumbnailList } from "./thumbnails";

export interface SidebarHost extends ThumbnailHost {
  goToDestination(dest: unknown): void;
  openLink(url: string, label: string): void;
}

export type SidebarTab = "pages" | "outline";

interface OutlineItem {
  title: string;
  dest: unknown;
  url: string | null;
  bold?: boolean;
  italic?: boolean;
  items: OutlineItem[];
}

export class Sidebar {
  readonly root: HTMLElement;
  private readonly thumbnails: ThumbnailList;
  private readonly outline = el("div", { class: "outline", attrs: { role: "tree" } });
  private readonly tabs: Record<SidebarTab, HTMLButtonElement>;
  private tab: SidebarTab = "pages";
  private open = false;
  private destroyed = false;

  constructor(
    private readonly pdf: PDFDocumentProxy,
    private readonly host: SidebarHost,
  ) {
    this.tabs = {
      pages: this.tabButton("pages", "Páginas", "layers"),
      outline: this.tabButton("outline", "Sumário", "list"),
    };
    const body = el("div", { class: "sidebar-body" });
    this.thumbnails = new ThumbnailList(pdf, body, host);
    body.append(this.thumbnails.root, this.outline);
    this.root = el("aside", { class: "sidebar", attrs: { "aria-label": "Navegação" } }, [
      el("div", { class: "segmented", attrs: { role: "tablist" } }, [
        this.tabs.pages,
        this.tabs.outline,
      ]),
      body,
    ]);
    this.root.hidden = true;
    this.show("pages");
    void this.buildOutline();
  }

  private tabButton(
    which: SidebarTab,
    label: string,
    iconName: "layers" | "list",
  ): HTMLButtonElement {
    return el(
      "button",
      {
        class: "segment",
        attrs: { type: "button", role: "tab" },
        on: { click: () => this.show(which) },
      },
      [icon(iconName, 15), el("span", { text: label })],
    );
  }

  /** A seção à vista. */
  get current(): SidebarTab {
    return this.tab;
  }

  show(which: SidebarTab): void {
    this.tab = which;
    for (const [key, tab] of Object.entries(this.tabs)) {
      const active = key === which;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", String(active));
    }
    this.thumbnails.root.hidden = which !== "pages";
    this.outline.hidden = which !== "outline";
    this.thumbnails.setShown(this.open && which === "pages");
  }

  /** Fechada, a barra sai do layout e não desenha miniatura nem segue a página. */
  setOpen(open: boolean): void {
    this.open = open;
    this.root.hidden = !open;
    this.thumbnails.setShown(open && this.tab === "pages");
  }

  setLabels(labels: readonly string[]): void {
    this.thumbnails.setLabels(labels);
  }

  markCurrent(page: number): void {
    this.thumbnails.markCurrent(page);
  }

  setRotation(rotation: number): void {
    this.thumbnails.setRotation(rotation);
  }

  // ── Sumário ───────────────────────────────────────────────────────────────

  private async buildOutline(): Promise<void> {
    const items = (await this.pdf.getOutline()) as OutlineItem[] | null;
    if (this.destroyed) return;
    if (!items || items.length === 0) {
      this.outline.append(
        el("div", { class: "empty-note" }, [
          icon("list", 22),
          el("p", { text: "Este PDF não tem sumário." }),
        ]),
      );
      return;
    }
    this.outline.append(this.outlineLevel(items, 0));
  }

  private outlineLevel(items: OutlineItem[], depth: number): HTMLElement {
    const group = el("div", {
      class: "outline-group",
      attrs: { role: depth === 0 ? "presentation" : "group" },
    });
    for (const item of items) {
      const children = item.items.length > 0 ? this.outlineLevel(item.items, depth + 1) : null;
      // Os níveis de cima abertos, os de baixo fechados — como os leitores costumam fazer.
      if (children) children.hidden = depth >= 1;
      group.append(this.outlineRow(item, children));
      if (children) group.append(children);
    }
    return group;
  }

  private outlineRow(item: OutlineItem, children: HTMLElement | null): HTMLElement {
    const classes = ["outline-title"];
    if (item.bold) classes.push("bold");
    if (item.italic) classes.push("italic");
    return el(
      "div",
      {
        class: "outline-item",
        attrs: { role: "treeitem", tabindex: "0" },
        title: item.url ? `${item.title}\n${item.url}` : item.title,
        dataset: item.url ? { destination: item.url } : {},
        on: {
          click: () => this.follow(item),
          keydown: (event) => {
            // O Enter na seta de expandir é dela, e não do item.
            if (event.key === "Enter" && event.target === event.currentTarget) this.follow(item);
          },
        },
      },
      [
        children ? outlineToggle(children) : el("span", { class: "outline-spacer" }),
        el("span", { class: classes.join(" "), text: item.title }),
      ],
    );
  }

  private follow(item: OutlineItem): void {
    if (item.dest !== null && item.dest !== undefined) {
      this.host.goToDestination(item.dest);
    } else if (item.url) {
      this.host.openLink(item.url, item.title);
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.thumbnails.destroy();
  }
}

/** O botão que abre e fecha o nível `children` do sumário. */
function outlineToggle(children: HTMLElement): HTMLButtonElement {
  const toggle = el(
    "button",
    {
      class: children.hidden ? "outline-toggle" : "outline-toggle open",
      attrs: {
        type: "button",
        "aria-label": "Expandir",
        "aria-expanded": String(!children.hidden),
      },
      on: {
        click: (event) => {
          event.stopPropagation();
          children.hidden = !children.hidden;
          toggle.classList.toggle("open", !children.hidden);
          toggle.setAttribute("aria-expanded", String(!children.hidden));
        },
      },
    },
    [icon("chevron-right", 14)],
  );
  return toggle;
}
