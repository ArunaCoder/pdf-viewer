// O sumário (outline) do PDF, como uma seção da barra lateral.

import { el } from "./dom";
import { icon } from "./icons";
import type { PDFDocumentProxy } from "./pdfjs";
import type { SidebarContent } from "./sidebar-sections";

export interface OutlineHost {
  goToDestination(dest: unknown): void;
  openLink(url: string, label: string): void;
}

interface OutlineItem {
  title: string;
  dest: unknown;
  url: string | null;
  bold?: boolean;
  italic?: boolean;
  items: OutlineItem[];
}

export class Outline implements SidebarContent {
  readonly root = el("div", {
    class: "outline",
    attrs: { role: "tree", "aria-label": "Sumário" },
  });
  private destroyed = false;

  constructor(
    private readonly pdf: PDFDocumentProxy,
    private readonly host: OutlineHost,
  ) {
    void this.build();
  }

  destroy(): void {
    this.destroyed = true;
  }

  private async build(): Promise<void> {
    const items = (await this.pdf.getOutline()) as OutlineItem[] | null;
    if (this.destroyed) return;
    if (!items || items.length === 0) {
      this.root.append(
        el("div", { class: "empty-note" }, [
          icon("list", 22),
          el("p", { text: "Este PDF não tem sumário." }),
        ]),
      );
      return;
    }
    this.root.append(this.level(items, 0));
  }

  private level(items: OutlineItem[], depth: number): HTMLElement {
    const group = el("div", {
      class: "outline-group",
      attrs: { role: depth === 0 ? "presentation" : "group" },
    });
    for (const item of items) {
      const children = item.items.length > 0 ? this.level(item.items, depth + 1) : null;
      // Os níveis de cima abertos, os de baixo fechados — como os leitores costumam fazer.
      if (children) children.hidden = depth >= 1;
      group.append(this.row(item, children));
      if (children) group.append(children);
    }
    return group;
  }

  private row(item: OutlineItem, children: HTMLElement | null): HTMLElement {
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
        children ? toggleFor(children) : el("span", { class: "outline-spacer" }),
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
}

/** O botão que abre e fecha o nível `children` do sumário. */
function toggleFor(children: HTMLElement): HTMLButtonElement {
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
