// O painel de anexos do documento: o cabeçalho, o filtro, a seleção e os gestos.
//
// Tudo o que se decide sobre um anexo — tipo, se pode abrir, se confere com o que o PDF
// declara — vem pronto do Rust. Aqui só se escolhe como mostrar.

import { askAboutBlocked, confirmManyTabs, confirmOpen } from "./attachment-dialogs";
import { AttachmentGrid } from "./attachment-grid";
import {
  listRows,
  listStatus,
  SORT_NAMES,
  type Sort,
  selectAll,
  selectRange,
} from "./attachment-list";
import {
  batchNotice,
  integrityNote,
  isBlocked,
  missingNote,
  openedPdfsNotice,
  savedNotice,
} from "./attachment-notes";
import { AttachmentPreview, warningNote } from "./attachment-preview";
import { saveReport } from "./attachment-report";
import { ContentSearch } from "./attachment-search-view";
import { append, clear, el } from "./dom";
import { countLabel, originLabel } from "./format";
import { type IconName, icon } from "./icons";
import {
  type Attachment,
  type AttachmentListing,
  type DocumentInfo,
  type Integrity,
  type IpcFailure,
  type OpenFailure,
  openAttachmentAsDocument,
  openAttachmentExternally,
  saveAttachment,
  saveAttachments,
  toFailure,
  type Unreadable,
  verifyAttachment,
} from "./ipc";
import { reportFailures } from "./open-failures";
import { savedToast } from "./saved-notice";
import type { Term } from "./text-search";
import { button, type MenuEntry, showMenu, showProgress, toast, withProgress } from "./ui";

/** De quantos anexos em diante procurar entre eles e marcar vários poupa trabalho. */
const MIN_TO_CHOOSE = 3;

/** Até quantos PDFs se abrem de uma vez sem perguntar: a faixa cheia de abas não se desfaz com
 * um gesto só. */
const MAX_TABS_UNASKED = 15;

export interface AttachmentHost {
  documentId: number;
  /**
   * Abre o documento que saiu de um anexo numa aba nova, ao lado da deste documento, com a busca
   * por `found` já feita; `front` a põe à frente.
   */
  openDocument(info: DocumentInfo, found: Term | null, front: boolean): void;
}

/** Um clipe desenhado na página: o nome que o pdf.js leu e a página em que ele está. */
export interface Clip {
  name: string;
  page: number;
}

/**
 * O anexo da lista que corresponde ao clipe. O nome pode ter sido limpo pelo Rust, e então
 * vale o único anexo daquela página.
 */
export function attachmentOfClip(attachments: Attachment[], clip: Clip): Attachment | null {
  const onPage = attachments.filter(
    ({ origin }) => origin.kind === "page" && origin.number === clip.page,
  );
  const sameName = (attachment: Attachment): boolean => attachment.name === clip.name;
  const only = onPage.length === 1 ? onPage[0] : undefined;
  return onPage.find(sameName) ?? only ?? attachments.find(sameName) ?? null;
}

/** O que o painel mostra: carregando, a lista, ou a falha da leitura. */
type PanelState =
  | { kind: "loading" }
  | { kind: "ready"; listing: AttachmentListing }
  | { kind: "failed"; failure: IpcFailure };

export class AttachmentsPanel {
  readonly root: HTMLElement;
  /** O que o leitor de tela diz do painel que se abriu sozinho; fica fora dele, sempre no lugar. */
  readonly announcement = el("p", { class: "visually-hidden", attrs: { role: "status" } });
  private readonly body = el("div", { class: "drawer-body" });
  private readonly titleIcon = el("span", { class: "drawer-title-icon" }, [icon("paperclip", 17)]);
  private readonly count = el("span", { class: "drawer-count" });
  private readonly saveMany = button({
    label: "Salvar todos",
    icon: "download",
    variant: "soft",
    size: "sm",
    onClick: () => this.saveChosen(),
  });
  private readonly more = button({
    icon: "more",
    title: "Mais opções dos anexos",
    size: "sm",
    attrs: { "aria-haspopup": "menu", "aria-expanded": "false" },
    onClick: () => showMenu(this.more, this.moreEntries()),
  });
  private readonly filter = el("input", {
    attrs: {
      type: "search",
      placeholder: "Filtrar anexos",
      "aria-label": "Filtrar anexos",
      autocomplete: "off",
      spellcheck: "false",
    },
    on: { input: () => this.typed(), keydown: (event) => this.onFilterKey(event) },
  });
  private readonly content: ContentSearch;
  private readonly clearFilter = button({
    icon: "x",
    title: "Limpar filtro",
    size: "sm",
    onClick: () => this.resetFilter(),
  });
  private readonly sortButton = button({
    icon: "sort",
    title: "Ordenar",
    size: "sm",
    attrs: { "aria-haspopup": "menu", "aria-expanded": "false" },
    onClick: () => this.sortMenu(),
  });
  private readonly finding = el("div", { class: "attachment-finding" }, [
    el("div", { class: "attachment-filter" }, [icon("search", 15), this.filter, this.clearFilter]),
    this.sortButton,
  ]);
  private readonly allBox = el("input", {
    attrs: { type: "checkbox" },
    on: { change: () => this.selectShown(this.allBox.checked) },
  });
  private readonly status = el("span", { class: "attachment-status", attrs: { role: "status" } });
  private readonly tools: HTMLElement;
  private readonly noneFound = el("div", { class: "empty-note" }, [
    icon("search", 22),
    el("p", { text: "Nenhum anexo com esse filtro." }),
    button({
      label: "Buscar também no conteúdo",
      variant: "soft",
      size: "sm",
      onClick: () => {
        this.filter.focus();
        this.content.setOn(true);
      },
    }),
  ]);
  private readonly grid = new AttachmentGrid(this.body, {
    activate: (attachment) => void this.activate(attachment),
    save: (attachment) => this.save(attachment),
    entries: (attachment) => this.entries(attachment),
    select: (id, on, extend) => {
      const from = extend ? this.lastSelected : null;
      this.lastSelected = id;
      this.setSelected(selectRange(this.selected, this.grid.shownIds, { from, to: id, on }));
    },
    selectShown: () => this.selectShown(true),
  });
  private state: PanelState = { kind: "loading" };
  private sort: Sort = "document";
  private selected: ReadonlySet<number> = new Set();
  /** De onde a seleção com Shift se estende. */
  private lastSelected: number | null = null;
  /** O clipe da página que a pessoa acionou, até a próxima lista ou o próximo clipe. */
  private clip: Clip | null = null;
  private readonly opening = new Set<number>();
  /** Se a relação dos anexos ou os PDFs em abas, que demoram, estão a caminho. */
  private reporting = false;
  private openingPdfs = false;

  constructor(
    private readonly host: AttachmentHost,
    onClose: () => void,
  ) {
    this.content = new ContentSearch({
      documentId: host.documentId,
      inOrder: () => this.inOrder,
      changed: (restarted) => this.arrange(restarted),
      switched: () => {
        const name = this.content.on ? "Buscar nos anexos" : "Filtrar anexos";
        this.filter.placeholder = name;
        this.filter.setAttribute("aria-label", name);
        this.arrange();
      },
      announce: (text) => this.announce(text),
      open: (attachment) => void this.activate(attachment),
      focusField: () => this.filter.focus(),
    });
    this.tools = el("div", { class: "attachment-tools" }, [
      this.finding,
      this.content.controls,
      this.content.progress,
      el("div", { class: "attachment-selection" }, [
        el("label", {}, [this.allBox, "Selecionar todos"]),
        this.status,
      ]),
    ]);
    this.root = el("aside", { class: "drawer", attrs: { "aria-label": "Anexos" } }, [
      el("header", { class: "drawer-header" }, [
        el("div", { class: "drawer-title" }, [
          this.titleIcon,
          el("h2", { text: "Anexos" }),
          this.count,
        ]),
        el("div", { class: "drawer-actions" }, [
          this.saveMany,
          this.more,
          button({ icon: "x", title: "Fechar painel", size: "sm", onClick: onClose }),
        ]),
      ]),
      this.tools,
      this.body,
    ]);
    this.render();
  }

  destroy(): void {
    this.content.destroy();
    this.grid.destroy();
  }

  /** Se a pessoa deixou anexos marcados ou a lista filtrada. */
  get inUse(): boolean {
    return this.selected.size > 0 || this.filter.value !== "";
  }

  /** Quantos anexos legíveis o documento tem; `null` enquanto não se sabe. */
  get attachmentCount(): number | null {
    return this.state.kind === "ready" ? this.attachments.length : null;
  }

  get failed(): boolean {
    return this.state.kind === "failed";
  }

  setListing(listing: AttachmentListing): void {
    this.state = { kind: "ready", listing };
    const ids = new Set(listing.attachments.map(({ id }) => id));
    this.selected = new Set([...this.selected].filter((id) => ids.has(id)));
    // Antes de desenhar: os resultados que há são dos anexos da lista anterior.
    this.content.setListing(listing);
    this.render();
    // O clipe pode ter sido clicado antes de a lista chegar.
    if (this.clip) this.reveal(this.clip);
    else if (listing.initialId !== null) this.grid.reveal(listing.initialId);
  }

  /** Conta a quem não vê a tela que o painel se abriu a pedido do documento. */
  announceOpening(): void {
    const files = countLabel(this.attachments.length, "arquivo", "arquivos");
    this.announce(`O documento abriu o painel de anexos, com ${files}.`);
  }

  private announce(text: string): void {
    this.announcement.textContent = text;
  }

  setFailure(failure: IpcFailure): void {
    this.state = { kind: "failed", failure };
    this.render();
  }

  /** Destaca o anexo do clipe da página e leva o foco a ele. */
  reveal(clip: Clip): void {
    this.clip = clip;
    if (this.state.kind !== "ready") return;
    this.clip = null;
    const id = attachmentOfClip(this.attachments, clip)?.id ?? null;
    if (id !== null && !this.grid.shownIds.includes(id)) this.setFilter("");
    this.grid.reveal(id);
    if (id !== null) this.grid.focus();
  }

  /** O que se pode fazer com o anexo `id`: os itens do menu dele. */
  entriesOf(id: number): MenuEntry[] {
    const attachment = this.attachments.find((one) => one.id === id);
    return attachment ? this.entries(attachment) : [];
  }

  private get attachments(): Attachment[] {
    return this.state.kind === "ready" ? this.state.listing.attachments : [];
  }

  /** Os anexos na ordem em que a lista os mostra. */
  private get inOrder(): Attachment[] {
    return listRows(this.attachments, { query: "", sort: this.sort }).flatMap((row) =>
      row.kind === "attachment" ? [row.attachment] : [],
    );
  }

  // ── Montagem ──────────────────────────────────────────────────────────────

  private render(): void {
    clear(this.body);
    const count = this.attachments.length;
    this.count.textContent = count > 0 ? count.toLocaleString("pt-BR") : "";
    this.saveMany.hidden = count < 2;
    // Ao lado do botão, a contagem precisa do lugar do clipe.
    this.titleIcon.hidden = count >= 2;
    this.more.hidden = count === 0;
    this.tools.hidden = count < MIN_TO_CHOOSE;
    switch (this.state.kind) {
      case "loading":
        this.body.append(
          el("div", { class: "drawer-loading" }, [
            el("span", { class: "spinner" }),
            "Lendo anexos…",
          ]),
        );
        return;
      case "failed":
        this.body.append(
          emptyState("alert", "Não foi possível ler os anexos", this.state.failure.message),
        );
        return;
      case "ready":
        this.renderListing(this.state.listing);
        this.arrange();
        return;
    }
  }

  private renderListing(listing: AttachmentListing): void {
    const { attachments, unreadable } = listing;
    const missing = missingNote(listing);
    if (attachments.length === 0 && missing !== null) {
      this.body.append(emptyState("alert", "Não foi possível ler os anexos", missing));
    } else if (attachments.length === 0 && unreadable.length === 0) {
      this.body.append(
        emptyState("paperclip", "Nenhum anexo", "Este PDF não traz outros arquivos dentro dele."),
      );
    } else if (missing !== null) {
      this.body.append(warningNote(missing));
    }
    if (listing.portfolio && attachments.length > 0) this.body.append(portfolioNote());
    if (attachments.length > 0) {
      this.body.append(this.grid.root, this.noneFound, this.content.leftovers);
    }
    append(this.body, [
      unreadableSection(
        unreadable.filter((item) => item.reason === "missing_stream"),
        ["anexo perdido", "anexos perdidos"],
        "Estes arquivos estão na lista de anexos do PDF, mas o conteúdo deles não pôde ser encontrado.",
      ),
      unreadableSection(
        unreadable.filter((item) => item.reason === "not_embedded"),
        ["arquivo citado fora do PDF", "arquivos citados fora do PDF"],
        "O documento cita estes arquivos, mas eles não vieram dentro dele.",
      ),
    ]);
  }

  /** Refaz a lista com o filtro e a ordem que valem; do alto, a não ser que ela só cresça. */
  private arrange(fromTop = true): void {
    const { attachments } = this;
    const { hits } = this.content;
    const query = this.filter.value;
    const rows = listRows(attachments, { query, sort: this.sort, hits });
    this.clearFilter.hidden = query === "";
    this.sortButton.classList.toggle("active", this.sort !== "document");
    // Da busca no conteúdo, quem diz que não achou é ela, com o que ficou por buscar.
    this.noneFound.hidden = rows.length > 0 || hits !== null;
    if (fromTop) this.body.scrollTop = 0;
    this.grid.show(rows, attachments.length >= MIN_TO_CHOOSE);
    this.setSelected(this.selected);
  }

  private setSelected(selected: ReadonlySet<number>): void {
    this.selected = selected;
    const shown = this.grid.shownIds;
    const visible = shown.filter((id) => selected.has(id)).length;
    this.allBox.checked = shown.length > 0 && visible === shown.length;
    this.allBox.indeterminate = visible > 0 && visible < shown.length;
    this.allBox.disabled = shown.length === 0;
    const label = this.saveMany.querySelector("span");
    if (label) label.textContent = selected.size > 0 ? "Salvar seleção" : "Salvar todos";
    const status = listStatus({
      total: this.attachments.length,
      // A busca no conteúdo conta por si, e a cada anexo que termina este número mudaria.
      shown: this.content.hits === null ? shown.length : this.attachments.length,
      selected: selected.size,
      hidden: selected.size - visible,
    });
    // Reescrito igual, o leitor de tela o leria de novo.
    if (this.status.textContent !== status) this.status.textContent = status;
    this.grid.mark(selected);
  }

  /** Marca ou desmarca tudo o que o filtro mostra; o que ele esconde fica como está. */
  private selectShown(on: boolean): void {
    this.setSelected(selectAll(this.selected, this.grid.shownIds, on));
  }

  // ── Filtro e ordem ────────────────────────────────────────────────────────

  private setFilter(query: string): void {
    this.filter.value = query;
    this.typed();
  }

  private typed(): void {
    const query = this.filter.value;
    this.content.type(query);
    this.clearFilter.hidden = query === "";
    // A busca no conteúdo refaz a lista quando tiver o que mostrar.
    if (!this.content.on || query.trim() === "") this.arrange();
  }

  private resetFilter(): void {
    this.setFilter("");
    this.filter.focus();
  }

  private onFilterKey(event: KeyboardEvent): void {
    if (event.key === "Escape" && this.filter.value !== "") this.resetFilter();
    else if (event.key === "Enter") this.content.type(this.filter.value, true);
    else if (event.key !== "ArrowDown" || !this.grid.focus()) return;
    event.preventDefault();
    event.stopPropagation();
  }

  private sortMenu(): void {
    showMenu(this.sortButton, [
      { heading: "Ordenar por" },
      ...Object.entries(SORT_NAMES).map(
        ([sort, label]): MenuEntry => ({
          label,
          kind: "choice",
          checked: sort === this.sort,
          run: () => {
            this.sort = sort as Sort;
            this.arrange();
          },
        }),
      ),
    ]);
  }

  // ── Gestos ────────────────────────────────────────────────────────────────

  private entries(attachment: Attachment): MenuEntry[] {
    const show = (label: string, iconName: IconName): MenuEntry => ({
      label,
      icon: iconName,
      run: () => this.preview(attachment),
    });
    const asTab: MenuEntry = {
      label: "Abrir em nova aba",
      icon: "arrow-up-right",
      run: () => void this.openAsTab(attachment),
    };
    // A prévia é uma só, e o item diz o que há nela: o conteúdo ou só o que o PDF declara.
    const reading: Record<Attachment["kind"], MenuEntry[]> = {
      pdf: [asTab, show("Detalhes", "info")],
      image: [show("Visualizar", "eye")],
      text: [show("Visualizar", "eye")],
      document: [show("Visualizar", "eye")],
      other: [show("Detalhes", "info")],
    };
    return [
      ...reading[attachment.kind],
      { separator: true },
      { label: "Salvar como…", icon: "download", run: () => void this.save(attachment) },
      {
        label: "Abrir com o aplicativo padrão",
        icon: "external",
        disabled: isBlocked(attachment),
        run: () => void this.openExternally(attachment),
      },
    ];
  }

  /** O gesto principal: o PDF abre em aba; o resto, na prévia. */
  private async activate(attachment: Attachment): Promise<void> {
    if (attachment.kind === "pdf") await this.openAsTab(attachment);
    else this.preview(attachment);
  }

  private async openAsTab(attachment: Attachment): Promise<void> {
    // O segundo clique de um duplo clique não abre a segunda aba.
    if (this.opening.has(attachment.id)) return;
    this.opening.add(attachment.id);
    const found = this.content.foundIn(attachment)?.term ?? null;
    try {
      const info = await withProgress(
        `Abrindo ${attachment.name}…`,
        openAttachmentAsDocument(this.host.documentId, attachment.id),
      );
      this.host.openDocument(info, found, true);
      warnIfSuspect(attachment, await verifyAttachment(this.host.documentId, attachment.id));
    } catch (error) {
      toast("error", toFailure(error).message);
    } finally {
      this.opening.delete(attachment.id);
    }
  }

  private async save(attachment: Attachment): Promise<void> {
    try {
      const saved = await saveAttachment(this.host.documentId, attachment.id);
      if (!saved) return;
      const { kind, text } = savedNotice(attachment, saved);
      savedToast(kind, text, saved.place);
    } catch (error) {
      toast("error", toFailure(error).message);
    }
  }

  private async openExternally(attachment: Attachment): Promise<void> {
    const { open } = attachment;
    const asks = open.verdict === "confirm";
    if (asks && !(await confirmOpen(attachment, open.risk))) return;
    try {
      const integrity = await openAttachmentExternally(this.host.documentId, attachment.id, asks);
      warnIfSuspect(attachment, integrity);
    } catch (error) {
      toast("error", toFailure(error).message);
    }
  }

  /**
   * Os selecionados, inclusive os que o filtro esconde, ou, sem seleção, todos; e os ids deles,
   * como o Rust os espera: `null` quando são todos.
   */
  private get chosen(): { ids: number[] | null; attachments: Attachment[] } {
    const { inOrder, selected } = this;
    if (selected.size === 0) return { ids: null, attachments: inOrder };
    return { ids: [...selected], attachments: inOrder.filter(({ id }) => selected.has(id)) };
  }

  /** O que se faz com vários de uma vez, além de salvá-los. */
  private moreEntries(): MenuEntry[] {
    const { ids, attachments } = this.chosen;
    const pdfs = attachments.filter(({ kind }) => kind === "pdf");
    return [
      {
        label: ids === null ? "Salvar relação dos anexos…" : "Salvar relação da seleção…",
        title: "Uma planilha com nome, tipo, tamanho, datas e o SHA-256 de cada um",
        icon: "list",
        disabled: this.reporting,
        run: () => void this.saveReport(ids),
      },
      {
        label: ids === null ? "Abrir os PDFs em abas" : "Abrir os PDFs da seleção em abas",
        icon: "arrow-up-right",
        disabled: pdfs.length === 0 || this.openingPdfs,
        run: () => void this.openPdfs(pdfs),
      },
    ];
  }

  private async saveReport(ids: number[] | null): Promise<void> {
    this.reporting = true;
    try {
      await saveReport(this.host.documentId, ids);
    } finally {
      this.reporting = false;
    }
  }

  private async openPdfs(pdfs: Attachment[]): Promise<void> {
    if (pdfs.length > MAX_TABS_UNASKED && !(await confirmManyTabs(pdfs.length))) return;
    this.openingPdfs = true;
    try {
      await this.openAsTabs(pdfs);
    } finally {
      this.openingPdfs = false;
    }
  }

  /** Abre cada um numa aba, na ordem da lista e com o primeiro à frente, e diz quais não abriram. */
  private async openAsTabs(pdfs: Attachment[]): Promise<void> {
    const opened: Array<{ info: DocumentInfo; attachment: Attachment }> = [];
    const failed: OpenFailure[] = [];
    const suspect: string[] = [];
    const progress = showProgress("Abrindo os PDFs…");
    for (const [position, attachment] of pdfs.entries()) {
      const { id, name } = attachment;
      progress.update(`Abrindo ${name} (${position + 1} de ${pdfs.length})…`);
      try {
        const info = await openAttachmentAsDocument(this.host.documentId, id);
        opened.push({ info, attachment });
        const verdict = await verifyAttachment(this.host.documentId, id);
        if (integrityNote(verdict).suspect) suspect.push(name);
      } catch (error) {
        const { code, detail } = toFailure(error);
        failed.push({ name, error: { code, message: detail } });
      }
    }
    progress.end();
    // Cada aba nova entra logo depois da deste documento: de trás para a frente, ficam em ordem.
    for (const [position, { info, attachment }] of [...opened.entries()].reverse()) {
      const found = this.content.foundIn(attachment)?.term ?? null;
      this.host.openDocument(info, found, position === 0);
    }
    if (opened.length > 0) {
      const { kind, text } = openedPdfsNotice(opened.length, pdfs.length, suspect);
      toast(kind, text);
    }
    reportFailures(failed);
  }

  private async saveChosen(): Promise<void> {
    const { ids, attachments: chosen } = this.chosen;
    const blocked = chosen.filter(isBlocked);
    const choice =
      blocked.length > 0
        ? await askAboutBlocked(blocked, chosen.length - blocked.length)
        : "include";
    if (choice === null) return;
    try {
      const batch = await saveAttachments(this.host.documentId, ids, choice === "include");
      if (!batch) return;
      const { kind, text } = batchNotice(batch);
      savedToast(kind, text, batch.place);
    } catch (error) {
      toast("error", toFailure(error).message);
    }
  }

  private preview(attachment: Attachment): void {
    new AttachmentPreview(
      {
        documentId: this.host.documentId,
        openAsTab: (one) => this.openAsTab(one),
        openExternally: (one) => this.openExternally(one),
        save: (one) => this.save(one),
      },
      attachment,
      this.content.foundIn(attachment),
    ).open();
  }
}

/** Os arquivos citados que não rendem anexo, com o porquê; nada quando não há nenhum. */
function unreadableSection(
  items: Unreadable[],
  [singular, plural]: [string, string],
  explanation: string,
): HTMLElement | null {
  if (items.length === 0) return null;
  return el("section", { class: "unreadable" }, [
    el("h3", { text: countLabel(items.length, singular, plural) }),
    el("p", { class: "muted", text: explanation }),
    el(
      "ul",
      {},
      items.map((item) =>
        el("li", {}, [
          icon(item.reason === "not_embedded" ? "external" : "alert", 14),
          el("span", { text: item.name ?? "Arquivo sem nome" }),
          el("span", { class: "muted", text: ` · ${originLabel(item.origin)}` }),
        ]),
      ),
    ),
  ]);
}

/** O que há de diferente no portfólio, cuja capa costuma mandar abrir outro programa. */
function portfolioNote(): HTMLElement {
  return el("p", { class: "attachment-note neutral" }, [
    icon("folder-open", 16),
    el("span", {
      text: "Este PDF é um portfólio: ele guarda os arquivos abaixo, e a página costuma ser só a capa.",
    }),
  ]);
}

function warnIfSuspect(attachment: Attachment, verdict: Integrity): void {
  const { suspect, text } = integrityNote(verdict);
  if (suspect) toast("warning", `${attachment.name}: ${text}`);
}

function emptyState(iconName: IconName, title: string, text: string): HTMLElement {
  return el("div", { class: "empty-note" }, [
    el("span", { class: "empty-icon" }, [icon(iconName, 26)]),
    el("strong", { text: title }),
    el("p", { text }),
  ]);
}
