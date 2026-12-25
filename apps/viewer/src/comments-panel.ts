// A seção "Comentários" da barra lateral: o que há de anotado no documento, página a página,
// com filtro. Escolher um item leva a ele na página.

import {
  type Comment,
  choicesIn,
  KIND_NAMES,
  type Mark,
  type MarkKind,
  matches,
  NO_FILTER,
  type Reply,
} from "./comment-list";
import type { CommentSource } from "./comment-source";
import { el, replaceChildren } from "./dom";
import { countLabel } from "./format";
import { type IconName, icon } from "./icons";
import { listTarget } from "./list-keys";
import type { SidebarContent } from "./sidebar-sections";
import { button, showMenu } from "./ui";

export interface CommentsHost {
  /** O número da página como o documento o mostra. */
  pageName(page: number): string;
  /** Mostra a anotação na página. */
  show(mark: Mark): void;
}

/** Quantos itens entram por vez. */
const BATCH = 200;
/** O texto de um comentário, em caracteres; o arquivo pode trazer um sem fim. */
const MAX_TEXT = 4000;
/** Quantas respostas uma conversa mostra, e quantos autores o menu do filtro oferece. */
const MAX_REPLIES = 100;
const MAX_AUTHORS = 50;
/** Quanto se espera depois de uma anotação mudar: quem digita ou arrasta muda muitas vezes. */
const CHANGE_DELAY_MS = 250;
/** De quanto em quanto tempo os trechos já lidos aparecem, num documento longo. */
const QUOTES_EVERY_MS = 200;

const ICONS: Record<MarkKind, IconName> = {
  note: "comment",
  highlight: "highlighter",
  underline: "text",
  strikeout: "text",
  text: "text",
  drawing: "pencil",
  shape: "pencil",
  image: "image",
  insertion: "text",
};

let threads = 0;

interface Row {
  readonly item: HTMLLIElement;
  readonly button: HTMLButtonElement;
  readonly quote: HTMLElement;
  /** O que a linha mostra: enquanto não muda, ela é a mesma. */
  readonly shows: string;
}

export class CommentsPanel implements SidebarContent {
  readonly root = el("div", { class: "comments", attrs: { tabindex: "-1" } });
  private readonly field = el("input", {
    class: "input",
    attrs: {
      type: "search",
      placeholder: "Filtrar comentários",
      "aria-label": "Filtrar comentários",
      spellcheck: "false",
      autocomplete: "off",
    },
    on: {
      input: () => this.setFilter({ query: this.field.value }),
      keydown: (event) => {
        if (event.key !== "ArrowDown") return;
        event.preventDefault();
        this.shownRows()[0]?.button.focus();
      },
    },
  });
  private readonly menuButton = button({
    icon: "filter",
    title: "Filtrar por tipo ou autor",
    attrs: { "aria-haspopup": "menu", "aria-expanded": "false" },
    onClick: () => this.filterMenu(),
  });
  private readonly status = el("p", { class: "comments-status", attrs: { role: "status" } });
  private readonly tools = el("div", { class: "comments-tools" }, [
    el("div", { class: "comments-filter" }, [this.field, this.menuButton]),
    this.status,
  ]);
  private readonly list = el("div", {
    class: "comments-list",
    on: { keydown: (event) => this.onKey(event) },
  });
  private readonly note = el("div", { class: "empty-note" });
  private readonly moreButton = button({
    label: "Mostrar mais",
    variant: "soft",
    onClick: () => this.showMore(),
  });
  private comments: readonly Comment[] = [];
  private readonly quotes = new Map<string, string>();
  private filter = NO_FILTER;
  private limit = BATCH;
  private state: "loading" | "failed" | "ready" = "loading";
  private readonly rows = new Map<string, Row>();
  private readonly pages = new Map<number, HTMLElement>();
  /** O item escolhido por último, aberto por inteiro. */
  private current: string | null = null;
  private shown = false;
  private stale = true;
  private timer = 0;
  /** A leitura em curso; a que começa depois torna a anterior sem efeito. */
  private reading = 0;

  constructor(
    private readonly source: Pick<CommentSource, "list" | "quoteOf">,
    private readonly host: CommentsHost,
  ) {
    this.root.append(this.tools, this.list, this.moreButton, this.note);
    this.render();
  }

  setShown(shown: boolean): void {
    this.shown = shown;
    if (shown && this.stale) void this.read();
  }

  /** Algo se anotou, mudou ou foi desfeito. */
  changed(): void {
    this.stale = true;
    window.clearTimeout(this.timer);
    if (this.shown) this.timer = window.setTimeout(() => void this.read(), CHANGE_DELAY_MS);
  }

  /** Os números que o documento dá às páginas chegaram. */
  renamePages(): void {
    for (const [page, section] of this.pages) {
      const title = section.querySelector("h3");
      if (title) title.textContent = this.pageTitle(page);
    }
  }

  destroy(): void {
    window.clearTimeout(this.timer);
    this.reading += 1;
  }

  // ── A leitura ─────────────────────────────────────────────────────────────

  private async read(): Promise<void> {
    this.reading += 1;
    const reading = this.reading;
    this.stale = false;
    try {
      const comments = await this.source.list();
      if (reading !== this.reading) return;
      this.comments = comments;
      this.state = "ready";
      this.render();
      await this.readQuotes(comments, () => reading === this.reading);
    } catch {
      if (reading !== this.reading) return;
      this.stale = true;
      this.state = "failed";
      this.render();
    }
  }

  private retry(): void {
    this.state = "loading";
    this.render();
    // O botão saiu com o aviso: quem o acionou espera na própria seção.
    this.root.focus();
    void this.read();
  }

  /** Os trechos marcados chegam depois: cada um pede o texto da página dele. */
  private async readQuotes(comments: readonly Comment[], valid: () => boolean): Promise<void> {
    let pending = false;
    let last = performance.now();
    for (const comment of comments) {
      const quote = await this.source.quoteOf(comment).catch(() => "");
      if (!valid()) return;
      if ((this.quotes.get(comment.id) ?? "") !== quote) {
        this.quotes.set(comment.id, quote);
        pending = true;
      }
      if (pending && performance.now() - last > QUOTES_EVERY_MS) {
        this.render();
        pending = false;
        last = performance.now();
      }
    }
    if (pending) this.render();
  }

  // ── O filtro ──────────────────────────────────────────────────────────────

  private setFilter(change: Partial<typeof NO_FILTER>): void {
    this.filter = { ...this.filter, ...change };
    this.limit = BATCH;
    this.render();
  }

  private clearFilter(): void {
    this.field.value = "";
    this.setFilter(NO_FILTER);
    this.field.focus();
  }

  private filterMenu(): void {
    const { kinds, authors } = choicesIn(this.comments);
    const { kind, author } = this.filter;
    showMenu(this.menuButton, [
      { heading: "Tipo" },
      {
        label: "Todos os tipos",
        checked: kind === null,
        run: () => this.setFilter({ kind: null }),
      },
      ...kinds.map((value) => ({
        label: KIND_NAMES[value][1],
        checked: kind === value,
        run: () => this.setFilter({ kind: value }),
      })),
      { separator: true },
      { heading: "Autor" },
      {
        label: "Todos os autores",
        checked: author === null,
        run: () => this.setFilter({ author: null }),
      },
      ...authors.slice(0, MAX_AUTHORS).map((value) => ({
        label: value,
        checked: author === value,
        run: () => this.setFilter({ author: value }),
      })),
    ]);
  }

  // ── A lista ───────────────────────────────────────────────────────────────

  private render(): void {
    const { comments, filter } = this;
    const found = comments.filter((comment) => matches(comment, this.quoteOf(comment), filter));
    const visible = found.slice(0, this.limit);
    this.renderTools(found.length);
    this.renderNote(found.length);
    this.moreButton.hidden = visible.length === found.length;
    const { activeElement } = document;
    const focused = this.shownRows().findIndex(({ button }) => button === activeElement);
    this.renderRows(visible);
    if (focused >= 0 && document.activeElement !== activeElement) this.focusNear(focused);
  }

  private renderTools(found: number): void {
    const total = this.comments.length;
    const { query, kind, author } = this.filter;
    this.tools.hidden = this.state !== "ready" || total === 0;
    const text =
      query.trim() === "" && kind === null && author === null
        ? countLabel(total, "comentário", "comentários")
        : `${found} de ${countLabel(total, "comentário", "comentários")}`;
    if (this.status.textContent !== text) this.status.textContent = text;
    this.menuButton.classList.toggle("active", kind !== null || author !== null);
  }

  /** O que se diz no lugar da lista vazia. */
  private renderNote(found: number): void {
    this.note.hidden = this.state === "ready" && found > 0;
    if (this.note.hidden) {
      this.setNote("", []);
    } else if (this.state === "loading") {
      this.setNote("loading", [
        el("span", { class: "spinner" }),
        el("p", { text: "Lendo os comentários…" }),
      ]);
    } else if (this.state === "failed") {
      this.setNote("failed", [
        icon("alert", 22),
        el("p", { text: "Não foi possível ler os comentários deste documento." }),
        button({ label: "Tentar de novo", variant: "soft", onClick: () => this.retry() }),
      ]);
    } else if (this.comments.length === 0) {
      this.setNote("empty", [
        icon("comment", 22),
        el("p", { text: "Nenhum comentário neste documento. O que você anotar aparece aqui." }),
      ]);
    } else {
      this.setNote("filtered", [
        icon("filter", 22),
        el("p", { text: "Nenhum comentário com este filtro." }),
        button({ label: "Limpar filtro", variant: "soft", onClick: () => this.clearFilter() }),
      ]);
    }
  }

  private setNote(name: string, children: Element[]): void {
    // Refeita a cada passo, ela perderia o foco do botão.
    if (this.note.dataset.note === name) return;
    this.note.dataset.note = name;
    replaceChildren(this.note, children);
  }

  private renderRows(visible: readonly Comment[]): void {
    const byPage = new Map<number, HTMLElement[]>();
    const ids = new Set<string>();
    for (const comment of visible) {
      ids.add(comment.id);
      const { item } = this.rowFor(comment);
      const items = byPage.get(comment.page);
      if (items) items.push(item);
      else byPage.set(comment.page, [item]);
    }
    for (const id of this.rows.keys()) if (!ids.has(id)) this.rows.delete(id);
    for (const page of this.pages.keys()) if (!byPage.has(page)) this.pages.delete(page);
    arrange(
      this.list,
      [...byPage].map(([page, items]) => {
        const section = this.sectionFor(page);
        const list = section.querySelector("ul");
        if (list) arrange(list, items);
        return section;
      }),
    );
    this.renderCurrent();
  }

  private sectionFor(page: number): HTMLElement {
    const known = this.pages.get(page);
    if (known) return known;
    const section = el("section", { class: "comments-page" }, [
      el("h3", { text: this.pageTitle(page) }),
      el("ul"),
    ]);
    this.pages.set(page, section);
    return section;
  }

  private pageTitle(page: number): string {
    return `Página ${this.host.pageName(page)}`;
  }

  /** A linha do comentário: a mesma de antes, se ele não mudou. */
  private rowFor(comment: Comment): Row {
    const { id, kind, author, date, text, color, replies } = comment;
    const shows = JSON.stringify([kind, author, date, text, color, replies]);
    const known = this.rows.get(id);
    const row = known?.shows === shows ? known : this.buildRow(comment, shows);
    const quote = this.quoteOf(comment);
    if (row.quote.textContent !== quote) row.quote.textContent = quote;
    row.quote.hidden = quote === "";
    this.rows.set(id, row);
    return row;
  }

  private buildRow(comment: Comment, shows: string): Row {
    const { kind, author, date, text, color, replies } = comment;
    const sign = el("span", { class: "comment-kind" }, [icon(ICONS[kind], 14)]);
    if (color !== null) sign.style.setProperty("--mark", color);
    sign.classList.toggle("colored", color !== null);
    const quote = el("q", { class: "comment-quote", attrs: { dir: "auto" } });
    const node = el("button", { class: "comment-button", attrs: { type: "button" } }, [
      el("span", { class: "comment-head" }, [
        sign,
        el("span", { class: "comment-name", text: KIND_NAMES[kind][0] }),
        author !== "" && el("span", { class: "comment-author", text: author, title: author }),
      ]),
      quote,
      text.trim() !== "" && textOf(text),
      date && el("span", { class: "comment-date", text: date.text }),
    ]);
    const thread = replies.length > 0 ? this.threadOf(replies) : null;
    if (thread) node.setAttribute("aria-describedby", thread.id);
    const item = el(
      "li",
      {
        class: "comment-row",
        dataset: { comment: comment.id },
        on: { click: () => this.choose(comment.id) },
      },
      [node, thread],
    );
    return { item, button: node, quote, shows };
  }

  private threadOf(replies: readonly Reply[]): HTMLElement {
    threads += 1;
    return el("div", { class: "comment-thread", attrs: { id: `comment-thread-${threads}` } }, [
      el("p", { text: countLabel(replies.length, "resposta", "respostas") }),
      el(
        "ul",
        {},
        replies
          .slice(0, MAX_REPLIES)
          .map(({ author, date, text }) =>
            el("li", {}, [
              el("span", { class: "comment-author", text: author || "Sem autor" }),
              textOf(text),
              date && el("span", { class: "comment-date", text: date.text }),
            ]),
          ),
      ),
      replies.length > MAX_REPLIES &&
        el("p", { text: `Aqui estão só as ${MAX_REPLIES} primeiras.` }),
    ]);
  }

  private choose(id: string): void {
    this.current = id;
    this.renderCurrent();
    // Movida na página, a anotação mantém a linha, mas não o lugar.
    const comment = this.comments.find((candidate) => candidate.id === id);
    if (comment) this.host.show(comment);
  }

  /** Só um item recebe o Tab; entre eles, andam as setas. */
  private renderCurrent(): void {
    const rows = this.shownRows();
    const reached = rows.find(({ item }) => item.dataset.comment === this.current) ?? rows[0];
    for (const row of rows) {
      const current = row.item.dataset.comment === this.current;
      row.item.classList.toggle("current", current);
      if (current) row.button.setAttribute("aria-current", "true");
      else row.button.removeAttribute("aria-current");
      row.button.tabIndex = row === reached ? 0 : -1;
    }
  }

  private showMore(): void {
    const before = this.limit;
    this.limit += BATCH;
    this.render();
    // O botão pode ter saído com o fim da lista; quem o acionou segue dali.
    this.shownRows()[before]?.button.focus();
  }

  /** O item com o foco saiu da lista — desfeito, apagado ou filtrado. */
  private focusNear(index: number): void {
    const rows = this.shownRows();
    (rows[Math.min(index, rows.length - 1)]?.button ?? this.root).focus();
  }

  private onKey(event: KeyboardEvent): void {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const rows = this.shownRows();
    const from = rows.findIndex(({ button }) => button === event.target);
    const row = rows[from];
    if (!row) return;
    // As linhas não têm todas a mesma altura: a tela se mede pela que está com o foco.
    const height = this.root.parentElement?.clientHeight ?? 0;
    const screen = Math.floor(height / Math.max(1, row.item.offsetHeight));
    const target = listTarget(event.key, from, { count: rows.length, screen });
    if (target === null) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "ArrowUp" && from === 0) this.field.focus();
    else rows[target]?.button.focus();
  }

  /** As linhas à vista, na ordem da tela. */
  private shownRows(): Row[] {
    return [...this.list.querySelectorAll<HTMLElement>(".comment-row")].flatMap(
      ({ dataset }) => this.rows.get(dataset.comment ?? "") ?? [],
    );
  }

  private quoteOf({ id }: Comment): string {
    return this.quotes.get(id) ?? "";
  }
}

function textOf(text: string): HTMLElement {
  const cut = text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
  return el("span", { class: "comment-text", text: cut.trim(), attrs: { dir: "auto" } });
}

/**
 * Põe os filhos na ordem dada mexendo só no que está fora do lugar: o que fica não perde o foco
 * nem um clique pela metade.
 */
function arrange(parent: HTMLElement, nodes: readonly HTMLElement[]): void {
  const staying = new Set<Element>(nodes);
  for (const child of [...parent.children]) if (!staying.has(child)) child.remove();
  let next = parent.firstElementChild;
  for (const node of nodes) {
    if (node === next) next = next.nextElementSibling;
    else parent.insertBefore(node, next);
  }
}
