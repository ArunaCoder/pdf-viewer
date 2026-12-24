// Os marcadores de leitura da própria pessoa, no alto do sumário: marcar a página, dar nome,
// voltar a ela, apagar. Ficam com o app, guardados pelo Rust, e não no PDF.

import { cleanName, MAX_BOOKMARKS, MAX_NAME, withBookmark, withoutBookmark } from "./bookmark-list";
import { el, replaceChildren } from "./dom";
import { countLabel } from "./format";
import { icon } from "./icons";
import { type Bookmark, listBookmarks, setBookmarks, toFailure } from "./ipc";
import { button, toast } from "./ui";

export interface BookmarksHost {
  readonly documentId: number;
  /** O documento veio de dentro de outro, e não de um arquivo. */
  readonly attached: boolean;
  /** Quantas páginas o documento tem. */
  pages(): number;
  /** O número da página como o documento o mostra. */
  pageName(page: number): string;
  goToPage(page: number): void;
  /** Põe a lista à vista. */
  reveal(): void;
  /** A página em leitura foi marcada ou deixou de ser. */
  changed(): void;
}

const NOTES = {
  empty:
    "Marque uma página para voltar a ela depois. O marcador fica neste computador; o PDF não muda.",
  attached: "Este PDF veio de um anexo: os marcadores valem enquanto ele estiver aberto.",
  forgotten:
    "O Violeta não está lembrando este documento: os marcadores valem enquanto ele estiver aberto.",
  unread: "Não foi possível ler os marcadores deste documento.",
};

let count = 0;

export class Bookmarks {
  readonly root: HTMLElement;
  private readonly rows = el("ul", { class: "bookmark-list" });
  private readonly note = el("p", { class: "bookmark-note" });
  private readonly toggleButton = button({
    icon: "bookmark",
    label: "Marcar",
    title: "Marcar esta página",
    size: "sm",
    onClick: () => void this.toggle({ naming: true }),
  });
  private list: readonly Bookmark[] = [];
  private page = 1;
  /** O campo em que se escreve o nome de um marcador, e a página dele. */
  private naming: { page: number; field: HTMLInputElement } | null = null;
  private loading: Promise<boolean> | null = null;
  private failed = false;
  /** Se o Rust guarda os marcadores para a próxima vez. */
  private kept = true;
  /** Se a última gravação chegou lá. */
  private stored = true;
  /** As gravações, uma depois da outra: a última é a que fica. */
  private saving: Promise<void> = Promise.resolve();
  /** Tira da tela o aviso que oferece mexer no marcador. */
  private dismissOffer: (() => void) | null = null;

  constructor(private readonly host: BookmarksHost) {
    count += 1;
    const titleId = `bookmarks-${count}`;
    this.root = el("section", { class: "bookmarks", attrs: { "aria-labelledby": titleId } }, [
      el("header", { class: "bookmarks-header" }, [
        el("h2", { text: "Seus marcadores", attrs: { id: titleId } }),
        this.toggleButton,
      ]),
      this.note,
      this.rows,
    ]);
    this.render();
  }

  /**
   * Busca os marcadores guardados; `false` se não deu. Sem eles não se marca nada: gravar só o
   * de agora apagaria os de antes.
   */
  load(): Promise<boolean> {
    this.loading ??= listBookmarks(this.host.documentId).then(
      ({ bookmarks, kept }) => {
        const { onlyHere } = this;
        if (!onlyHere) this.list = bookmarks;
        this.kept = kept;
        this.failed = false;
        if (onlyHere && kept) this.save(this.list);
        else this.render();
        return true;
      },
      () => {
        this.loading = null;
        this.failed = true;
        this.render();
        return false;
      },
    );
    return this.loading;
  }

  /** Se há marcadores que o Rust não tem: sem esta lista, eles se perderiam. */
  private get onlyHere(): boolean {
    return this.list.length > 0 && !(this.kept && this.stored);
  }

  /** Toma o lugar de `old`, a lista do mesmo documento noutra aba, antes de ler a guardada. */
  continueFrom(old: Bookmarks): void {
    if (!old.onlyHere) return;
    this.list = old.list;
    this.kept = old.kept;
    this.stored = old.stored;
  }

  /**
   * O que o app lembra da leitura foi apagado ou voltou a ser guardado. Os marcadores da tela
   * são da pessoa e continuam nela; o que muda é se ficam para a próxima vez.
   */
  async historyChanged(): Promise<void> {
    if (!this.loading || !(await this.loading)) return;
    const found = await listBookmarks(this.host.documentId).catch(() => null);
    if (found === null || found.kept === this.kept) return;
    const { kept } = found;
    this.kept = kept;
    if (kept && this.list.length > 0) this.save(this.list);
    else this.renderNote();
  }

  has(page: number): boolean {
    return this.list.some((bookmark) => bookmark.page === page);
  }

  /** A leitura está em `page`. */
  setPage(page: number): void {
    this.page = page;
    this.renderCurrent();
  }

  /** Os números que o documento dá às páginas chegaram. */
  renamePages(): void {
    // Quem está escrevendo um nome não perde o que digitou: a lista se refaz ao terminar.
    if (this.naming === null) this.render();
  }

  /**
   * Marca a página em leitura ou tira o marcador dela. Com `naming`, o nome já se escreve em
   * seguida; sem ele, é oferecido, para não tirar ninguém da leitura.
   */
  async toggle({ naming = false } = {}): Promise<void> {
    const { page } = this;
    if (!(await this.load())) {
      toast("error", NOTES.unread);
      return;
    }
    this.keepName();
    if (this.has(page)) {
      this.remove(page);
    } else if (this.list.length >= MAX_BOOKMARKS) {
      toast(
        "warning",
        `Este documento já tem ${countLabel(MAX_BOOKMARKS, "marcador", "marcadores")}. Apague algum antes.`,
      );
    } else {
      this.save(withBookmark(this.list, { page, name: this.defaultName(page) }));
      if (naming) this.rename(page);
      else this.offerName(page);
    }
  }

  destroy(): void {
    this.dismissOffer?.();
  }

  private offerName(page: number): void {
    this.dismissOffer?.();
    this.dismissOffer = toast("success", `Página ${this.host.pageName(page)} marcada.`, {
      label: "Dar nome",
      run: () => {
        this.host.reveal();
        if (this.has(page)) this.rename(page);
      },
    });
  }

  private remove(page: number): void {
    const removed = this.list.find((bookmark) => bookmark.page === page);
    if (!removed) return;
    const row = this.rowOf(page);
    const neighbour = row?.nextElementSibling ?? row?.previousElementSibling;
    const next = neighbour instanceof HTMLElement ? Number(neighbour.dataset.page) : 0;
    const focused = row?.contains(document.activeElement) === true;
    this.save(withoutBookmark(this.list, page));
    // O botão acionado saiu com a linha: o foco passa para a vizinha, e não para o nada.
    if (focused) (this.goButton(next) ?? this.toggleButton).focus();
    this.dismissOffer?.();
    this.dismissOffer = toast("info", `Marcador “${removed.name}” apagado.`, {
      label: "Desfazer",
      run: () => this.save(withBookmark(this.list, removed)),
    });
  }

  private save(list: readonly Bookmark[]): void {
    this.list = list;
    this.stored = false;
    this.render();
    this.saving = this.saving
      .then(async () => {
        const sent = this.list;
        const kept = await setBookmarks(this.host.documentId, sent);
        this.stored = kept && sent === this.list;
        if (kept === this.kept) return;
        this.kept = kept;
        this.renderNote();
      })
      .catch((error: unknown) => {
        const reason = toFailure(error).message;
        toast(
          "error",
          `Os marcadores não puderam ser guardados e somem quando a aba fechar. ${reason}`,
        );
      });
  }

  private defaultName(page: number): string {
    return cleanName(`Página ${this.host.pageName(page)}`);
  }

  // ── A lista ───────────────────────────────────────────────────────────────

  private renderNote(): void {
    const note = this.noteNow();
    this.note.textContent = note;
    this.note.hidden = note === "";
  }

  private noteNow(): string {
    if (this.failed) return NOTES.unread;
    if (!this.kept) return this.host.attached ? NOTES.attached : NOTES.forgotten;
    return this.list.length === 0 ? NOTES.empty : "";
  }

  private render(): void {
    this.renderNote();
    replaceChildren(
      this.rows,
      this.list.map((bookmark) => this.row(bookmark)),
    );
    this.rows.hidden = this.list.length === 0;
    this.renderCurrent();
  }

  private renderCurrent(): void {
    const marked = this.has(this.page);
    const name = this.host.pageName(this.page);
    this.toggleButton.classList.toggle("active", marked);
    this.toggleButton.setAttribute("aria-pressed", String(marked));
    this.toggleButton.setAttribute("aria-label", `Marcar a página ${name}`);
    this.toggleButton.title = marked
      ? `Tirar o marcador da página ${name}`
      : `Marcar a página ${name}`;
    for (const row of this.rows.querySelectorAll<HTMLElement>(".bookmark-row")) {
      const current = Number(row.dataset.page) === this.page;
      row.classList.toggle("current", current);
      const go = row.querySelector(".bookmark-go");
      if (current) go?.setAttribute("aria-current", "page");
      else go?.removeAttribute("aria-current");
    }
    this.host.changed();
  }

  private row(bookmark: Bookmark): HTMLLIElement {
    const { page, name } = bookmark;
    const children =
      this.naming?.page === page
        ? [this.naming.field]
        : [
            this.goTo(bookmark),
            button({
              icon: "pencil",
              title: `Mudar o nome de ${name}`,
              size: "sm",
              onClick: () => this.rename(page),
            }),
            button({
              icon: "trash",
              title: `Apagar o marcador ${name}`,
              size: "sm",
              onClick: () => this.remove(page),
            }),
          ];
    return el(
      "li",
      {
        class: "bookmark-row",
        dataset: { page: String(page) },
        on: { keydown: (event) => this.onKey(event, page) },
      },
      children,
    );
  }

  private goTo({ page, name }: Bookmark): HTMLButtonElement {
    // O arquivo pode ter sido trocado por outro, mais curto, depois de marcado.
    const missing = page > this.host.pages();
    const number = this.host.pageName(page);
    return el(
      "button",
      {
        class: missing ? "bookmark-go missing" : "bookmark-go",
        attrs: {
          type: "button",
          "aria-label": missing
            ? `${name}: o documento não tem mais a página ${number}`
            : `${name}, página ${number}`,
        },
        title: missing ? `O documento não tem mais a página ${number}` : name,
        on: {
          click: () => {
            if (missing) toast("info", `O documento não tem mais a página ${number}.`);
            else this.host.goToPage(page);
          },
        },
      },
      [
        icon("bookmark", 14),
        el("span", { class: "bookmark-name", text: name, attrs: { dir: "auto" } }),
        el("span", { class: "bookmark-page", text: number }),
      ],
    );
  }

  private onKey(event: KeyboardEvent, page: number): void {
    if (this.naming?.page === page || event.ctrlKey || event.altKey) return;
    if (event.key === "F2") this.rename(page);
    else if (event.key === "Delete") this.remove(page);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  // ── O nome ────────────────────────────────────────────────────────────────

  /** Troca a linha do marcador por um campo com o nome dele. */
  private rename(page: number): void {
    this.keepName();
    const field = el("input", {
      class: "input",
      attrs: {
        type: "text",
        "aria-label": "Nome do marcador",
        maxlength: String(MAX_NAME),
        autocomplete: "off",
      },
      on: {
        keydown: (event) => {
          if (event.key !== "Enter" && event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          this.endNaming(event.key === "Enter");
        },
        blur: () => this.endNaming(true),
      },
    });
    field.value = this.nameOf(page);
    this.naming = { page, field };
    this.render();
    field.focus();
    field.select();
  }

  private keepName(): void {
    this.endNaming(true);
  }

  private endNaming(keep: boolean): void {
    if (!this.naming) return;
    const { page, field } = this.naming;
    const focused = document.activeElement === field;
    this.naming = null;
    const before = this.nameOf(page);
    const name = keep ? cleanName(field.value) || this.defaultName(page) : before;
    if (name === before) this.render();
    else this.save(withBookmark(this.list, { page, name }));
    if (focused) this.goButton(page)?.focus();
  }

  private nameOf(page: number): string {
    return this.list.find((bookmark) => bookmark.page === page)?.name ?? this.defaultName(page);
  }

  private rowOf(page: number): HTMLElement | null {
    return this.rows.querySelector(`[data-page="${page}"]`);
  }

  private goButton(page: number): HTMLElement | null {
    return this.rowOf(page)?.querySelector<HTMLElement>(".bookmark-go") ?? null;
  }
}
