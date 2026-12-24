// O sumário (outline) do PDF, como uma seção da barra lateral: uma árvore que se anda pelo
// teclado e que acompanha a leitura.

import { el } from "./dom";
import { icon } from "./icons";
import { UNFOLLOWED } from "./link-service";
import { listTarget } from "./list-keys";
import {
  currentStart,
  hasChildren,
  nearestVisible,
  type OutlineItem,
  type OutlineNode,
  OutlineTree,
  orderStarts,
  type SectionStart,
} from "./outline-tree";
import { type PagePoint, pointOf } from "./page-point";
import type { PDFDocumentProxy } from "./pdfjs";
import type { SidebarContent } from "./sidebar-sections";
import { isLetter, Typeahead } from "./typeahead";
import { button, toast } from "./ui";

export interface OutlineHost {
  goToDestination(dest: unknown): Promise<void>;
  openLink(url: string, label: string): void;
  /** Cumpre um comando que o documento dá ao leitor. */
  runAction(action: string): void;
  showAttachments(): void;
  /** A altura do ponto na área de leitura: 0 no alto dela, 1 embaixo. */
  heightOf(point: PagePoint): number;
}

/** A seção está em leitura quando o título dela passa desta altura: os olhos ficam no alto. */
const READING_LINE = 0.3;
/** Quanto o título pode passar do alto da área e ainda estar à vista. */
const SLACK = 0.02;
/** Quantos destinos são resolvidos de uma vez, para não ocupar o worker com o sumário inteiro. */
const BATCH = 64;

export class Outline implements SidebarContent {
  readonly root = el("div", { class: "outline" });
  private readonly list = el("div", {
    class: "outline-tree",
    attrs: { role: "tree", "aria-label": "Sumário" },
    on: { click: (event) => this.onClick(event), keydown: (event) => this.onKey(event) },
  });
  private readonly typeahead = new Typeahead();
  private readonly rows = new Map<OutlineNode, HTMLElement>();
  private tree = new OutlineTree([]);
  private starts: SectionStart[] = [];
  /** O item em que o Tab entra na árvore. */
  private stop: OutlineNode | null = null;
  /** O item marcado: o da seção em leitura ou, com ele escondido, o nível que o esconde. */
  private marked: OutlineNode | null = null;
  private current: OutlineNode | null = null;
  /** O item seguido, enquanto o título dele está à vista. */
  private followed: SectionStart | null = null;
  private page = 1;
  private shown = false;
  private destroyed = false;

  constructor(
    private readonly pdf: PDFDocumentProxy,
    private readonly host: OutlineHost,
  ) {
    void this.build();
  }

  setShown(shown: boolean): void {
    this.shown = shown;
    if (shown) this.follow(this.page);
  }

  destroy(): void {
    this.destroyed = true;
  }

  /** A leitura andou, e está em `page`: marca a seção dela e a traz à vista na árvore. */
  follow(page: number): void {
    this.page = page;
    if (!this.shown) return;
    if (this.followed && !this.inView(this.followed)) this.followed = null;
    const start =
      this.followed ??
      currentStart(this.starts, page, (one) => this.host.heightOf(one) <= READING_LINE);
    const node = start?.node ?? null;
    if (node === this.current) return;
    this.current = node;
    this.mark();
    if (this.marked) this.rows.get(this.marked)?.scrollIntoView({ block: "nearest" });
  }

  private inView(point: PagePoint): boolean {
    const height = this.host.heightOf(point);
    return height >= -SLACK && height <= 1;
  }

  // ── Montagem ──────────────────────────────────────────────────────────────

  private async build(): Promise<void> {
    let items: OutlineItem[] | null;
    try {
      items = (await this.pdf.getOutline()) as OutlineItem[] | null;
    } catch {
      this.root.append(emptyNote("Não foi possível ler o sumário deste PDF."));
      return;
    }
    if (this.destroyed) return;
    if (!items || items.length === 0) {
      this.root.append(emptyNote("Este PDF não tem sumário."));
      return;
    }
    this.tree = new OutlineTree(items);
    this.stop = this.tree.nodes[0] ?? null;
    this.list.append(this.rowsOf(this.tree.visible()));
    if (this.tree.hasLevels) this.root.append(this.tools());
    this.root.append(this.list);
    await this.locate();
  }

  private tools(): HTMLElement {
    return el("div", { class: "panel-tools" }, [
      button({
        icon: "expand-all",
        title: "Expandir tudo",
        size: "sm",
        onClick: () => this.setAllOpen(true),
      }),
      button({
        icon: "collapse-all",
        title: "Recolher tudo",
        size: "sm",
        onClick: () => this.setAllOpen(false),
      }),
    ]);
  }

  /** Descobre onde cada seção começa. */
  private async locate(): Promise<void> {
    const { nodes } = this.tree;
    const found: SectionStart[] = [];
    for (let from = 0; from < nodes.length; from += BATCH) {
      const batch = nodes.slice(from, from + BATCH);
      const starts = await Promise.all(batch.map((node) => this.startOf(node)));
      if (this.destroyed) return;
      found.push(...starts.filter((start) => start !== null));
    }
    this.starts = orderStarts(found);
    this.follow(this.page);
  }

  private async startOf(node: OutlineNode): Promise<SectionStart | null> {
    if (!hasDestination(node.item)) return null;
    // Destino que não se lê fica fora da marcação; o item continua no sumário.
    const point = await pointOf(this.pdf, node.item.dest).catch(() => null);
    return point && { ...point, node };
  }

  private rowsOf(nodes: OutlineNode[]): DocumentFragment {
    const fragment = document.createDocumentFragment();
    for (const node of nodes) fragment.append(this.rowOf(node));
    return fragment;
  }

  private rowOf(node: OutlineNode): HTMLElement {
    const existing = this.rows.get(node);
    if (existing) return existing;
    const { item, level, position, siblings, index } = node;
    const classes = ["outline-title"];
    if (item.bold) classes.push("bold");
    if (item.italic) classes.push("italic");
    const title = item.title.trim() || "(sem título)";
    const row = el(
      "div",
      {
        class: "outline-item",
        title: item.url ? `${title}\n${item.url}` : title,
        dataset: { index: String(index), ...(item.url ? { destination: item.url } : {}) },
        attrs: {
          role: "treeitem",
          tabindex: node === this.stop ? "0" : "-1",
          "aria-level": String(level),
          "aria-posinset": String(position),
          "aria-setsize": String(siblings),
          ...(hasChildren(node) ? { "aria-expanded": String(node.open) } : {}),
        },
      },
      [
        el(
          "span",
          {
            class: hasChildren(node) ? "outline-toggle" : "outline-spacer",
            attrs: { "aria-hidden": "true" },
          },
          [hasChildren(node) ? icon("chevron-right", 14) : null],
        ),
        el("span", { class: classes.join(" "), text: title }),
      ],
    );
    row.style.setProperty("--level", String(level));
    this.rows.set(node, row);
    return row;
  }

  // ── Níveis ────────────────────────────────────────────────────────────────

  private setOpen(node: OutlineNode, open: boolean): void {
    if (!hasChildren(node) || node.open === open) return;
    const row = this.rowOf(node);
    if (open) {
      node.open = true;
      row.after(this.rowsOf(this.tree.below(node)));
    } else {
      const below = this.tree.below(node).map((one) => this.rowOf(one));
      node.open = false;
      if (below.some((one) => one === document.activeElement)) this.focusOn(node);
      for (const one of below) one.remove();
    }
    row.setAttribute("aria-expanded", String(open));
    this.settle();
  }

  private setAllOpen(open: boolean): void {
    this.tree.setAllOpen(open);
    for (const [node, row] of this.rows) {
      if (hasChildren(node)) row.setAttribute("aria-expanded", String(open));
    }
    this.list.replaceChildren(this.rowsOf(this.tree.visible()));
    this.settle();
    if (this.marked) this.rows.get(this.marked)?.scrollIntoView({ block: "nearest" });
  }

  /** O que era escondido pode ter aparecido, e o contrário: a marca e o Tab mudam de item. */
  private settle(): void {
    if (this.stop) this.setStop(nearestVisible(this.stop));
    this.mark();
  }

  // ── Marca e foco ──────────────────────────────────────────────────────────

  private mark(): void {
    const next = this.current && nearestVisible(this.current);
    if (next === this.marked) return;
    if (this.marked) this.rows.get(this.marked)?.removeAttribute("aria-current");
    this.marked = next;
    if (!next) return;
    this.rowOf(next).setAttribute("aria-current", "location");
    // Quem está andando na árvore não perde o lugar porque a página rolou.
    if (!this.list.contains(document.activeElement)) this.setStop(next);
  }

  private setStop(node: OutlineNode): void {
    if (this.stop) this.rows.get(this.stop)?.setAttribute("tabindex", "-1");
    this.stop = node;
    this.rowOf(node).tabIndex = 0;
  }

  private focusOn(node: OutlineNode | undefined): void {
    if (!node) return;
    this.setStop(node);
    this.rowOf(node).focus();
  }

  // ── Gestos ────────────────────────────────────────────────────────────────

  private nodeOf(target: EventTarget | null): OutlineNode | undefined {
    const row = (target as Element).closest<HTMLElement>(".outline-item");
    return row ? this.tree.nodes[Number(row.dataset.index)] : undefined;
  }

  private onClick(event: MouseEvent): void {
    const node = this.nodeOf(event.target);
    if (!node) return;
    this.setStop(node);
    if ((event.target as Element).closest(".outline-toggle")) this.setOpen(node, !node.open);
    else void this.activate(node);
  }

  /** Vai ao destino do item; o que é só um título abre ou fecha. */
  private async activate(node: OutlineNode): Promise<void> {
    const { item } = node;
    if (hasDestination(item)) {
      await this.host.goToDestination(item.dest);
      // A seção do fim da página não chega ao alto da tela, e é nela que a pessoa está.
      this.followed = await this.startOf(node);
      if (!this.destroyed) this.follow(this.page);
    } else if (item.url) this.host.openLink(item.url, item.title);
    else if (item.action) this.host.runAction(item.action);
    else if (item.attachment) this.host.showAttachments();
    else if (item.unsafeUrl) toast("info", UNFOLLOWED);
    else if (hasChildren(node)) this.setOpen(node, !node.open);
    else toast("info", "Este item do sumário não leva a nenhum lugar do documento.");
  }

  private onKey(event: KeyboardEvent): void {
    const node = this.nodeOf(event.target);
    if (!node || event.ctrlKey || event.altKey || event.metaKey) return;
    if (isLetter(event) && (event.key !== " " || this.typeahead.typing)) {
      this.type(event.key, node);
    } else if (!this.move(event.key, node)) return;
    event.preventDefault();
    event.stopPropagation();
  }

  /** O comando da tecla; `false` se ela não é da árvore. */
  private move(key: string, node: OutlineNode): boolean {
    switch (key) {
      case "Enter":
      case " ":
        void this.activate(node);
        return true;
      case "ArrowRight":
        if (hasChildren(node) && node.open) this.focusOn(this.tree.nodes[node.index + 1]);
        else this.setOpen(node, true);
        return true;
      case "ArrowLeft":
        if (hasChildren(node) && node.open) this.setOpen(node, false);
        else this.focusOn(node.parent ?? undefined);
        return true;
      default:
        return this.step(key, node);
    }
  }

  /** As teclas que andam pelos itens à vista. */
  private step(key: string, node: OutlineNode): boolean {
    const visible = this.tree.visible();
    const screen = Math.floor(this.list.clientHeight / Math.max(1, this.rowOf(node).offsetHeight));
    const target = listTarget(key, visible.indexOf(node), { count: visible.length, screen });
    if (target === null) return false;
    this.focusOn(visible[target]);
    return true;
  }

  private type(letter: string, node: OutlineNode): void {
    const visible = this.tree.visible();
    const labels = visible.map(({ item }) => item.title);
    this.focusOn(visible[this.typeahead.next(letter, labels, visible.indexOf(node))]);
  }
}

function hasDestination({ dest }: OutlineItem): boolean {
  return dest !== null && dest !== undefined;
}

function emptyNote(text: string): HTMLElement {
  return el("div", { class: "empty-note" }, [icon("list", 22), el("p", { text })]);
}
