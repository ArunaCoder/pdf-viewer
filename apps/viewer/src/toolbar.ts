// A barra de ferramentas: uma só, ligada à aba ativa. Ela não guarda estado do documento —
// lê o `ViewState` da aba a cada mudança e devolve os gestos à aba.

import type { FindOptions } from "./document-find";
import type { DocumentView } from "./document-view";
import { el } from "./dom";
import {
  FIND_OPTION_NAMES,
  FIND_RESTRICTIONS,
  NO_TEXT_TO_SEARCH,
  narrowingNames,
} from "./find-texts";
import { formatZoom } from "./format";
import { type IconName, icon } from "./icons";
import { viewerLib } from "./pdfjs";
import { MATCHES } from "./sidebar-sections";
import { button, closeMenu, commandEntry, type MenuEntry, showMenu } from "./ui";

export interface ToolbarActions {
  open(): void;
  /** Devolve a gravação em curso, para o botão mostrar o andamento. */
  save(): Promise<unknown> | undefined;
  saveCopy(): void;
  showInFolder(): void;
  print(): void;
  extractPages(): void;
  joinFiles(): void;
  toggleFullscreen(): void;
}

/** O que a barra usa da aba: o estado e os gestos, não quem os executa. */
export type ToolbarView = Pick<
  DocumentView,
  | "clearFind"
  | "find"
  | "findOptions"
  | "focus"
  | "focusMatches"
  | "goBack"
  | "goForward"
  | "goToLabel"
  | "info"
  | "nextPage"
  | "previousPage"
  | "properties"
  | "rotate"
  | "setDrawer"
  | "setFindOption"
  | "setNightMode"
  | "setScale"
  | "setScrollMode"
  | "setSidebar"
  | "setSpreadMode"
  | "showSignatures"
  | "state"
  | "toggleAnnotations"
  | "toggleBookmark"
  | "toggleMatches"
  | "zoomIn"
  | "zoomOut"
>;

const ZOOM_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];

/** Um conjunto da barra que cede lugar quando falta espaço, e onde ele passa a estar. */
interface Piece {
  hide: (hidden: boolean) => void;
  /** As linhas que o menu "Mais opções" ganha enquanto o conjunto está fora da barra. */
  entries?: () => MenuEntry[];
}

export class Toolbar {
  readonly root: HTMLElement;
  private view: ToolbarView | null = null;
  private readonly pageInput: HTMLInputElement;
  private readonly pageTotal = el("span", { class: "page-total", attrs: { id: "page-total" } });
  private readonly pageNote = note();
  private readonly zoomText = el("span", { class: "zoom-text" });
  private readonly zoomButton: HTMLButtonElement;
  private readonly searchInput: HTMLInputElement;
  private readonly searchCount = el("span", { class: "search-count" });
  private readonly searchNote = note();
  private readonly searchOptions: HTMLButtonElement;
  /** O que o leitor de tela diz da busca: a contagem à vista muda a cada página procurada. */
  private readonly searchSpoken = el("div", {
    class: "visually-hidden",
    attrs: { role: "status" },
  });
  private readonly matchesButton: HTMLButtonElement;
  private readonly searchBox: HTMLElement;
  private readonly searchButton: HTMLButtonElement;
  private readonly sidebarButton: HTMLButtonElement;
  private readonly saveButton: HTMLButtonElement;
  /** Não há lugar na barra para o botão de salvar. */
  private saveCrowded = false;
  private readonly printButton: HTMLButtonElement;
  private readonly annotateButton: HTMLButtonElement;
  private readonly attachmentsButton: HTMLButtonElement;
  private readonly attachmentsLabel = el("span", { text: "Anexos" });
  private readonly attachmentsBadge = el("span", { class: "badge" });
  private readonly backButton: HTMLButtonElement;
  private readonly forwardButton: HTMLButtonElement;
  private readonly previousButton: HTMLButtonElement;
  private readonly nextButton: HTMLButtonElement;
  private readonly moreButton: HTMLButtonElement;
  private readonly zoomButtons: HTMLButtonElement[];
  private readonly rotateButtons: HTMLButtonElement[];
  /** Os conjuntos que saem da barra, do que faz menos falta ao que faz mais. */
  private readonly pieces: Piece[];
  /** Quantos deles estão fora agora. */
  private hiddenPieces = 0;
  /** A busca não coube na barra: vira um botão, e o campo abre numa linha só dele. */
  private searchCollapsed = false;
  private searchOpen = false;
  /** Há um botão do mouse apertado, ou um dedo na tela. */
  private pressing = false;
  /** O que decide a largura da barra; igual, não há o que medir de novo. */
  private measured = "";

  constructor(private readonly actions: ToolbarActions) {
    this.sidebarButton = button({
      icon: "sidebar",
      command: "sidebar",
      onClick: () => this.view?.setSidebar(!this.view.state.sidebarShown),
    });
    this.backButton = button({
      icon: "arrow-left",
      command: "back",
      onClick: () => this.view?.goBack(),
    });
    this.forwardButton = button({
      icon: "arrow-right",
      command: "forward",
      onClick: () => this.view?.goForward(),
    });
    this.previousButton = button({
      icon: "chevron-left",
      command: "previousPage",
      onClick: () => this.view?.previousPage(),
    });
    this.nextButton = button({
      icon: "chevron-right",
      command: "nextPage",
      onClick: () => this.view?.nextPage(),
    });
    this.pageInput = this.pageField();
    this.zoomButton = el(
      "button",
      {
        class: "btn btn-ghost btn-md zoom-value",
        attrs: { type: "button", "aria-haspopup": "menu", "aria-expanded": "false" },
        on: { click: () => this.zoomMenu() },
      },
      [this.zoomText, icon("chevron-down", 14)],
    );
    this.zoomButtons = [
      button({ icon: "minus", command: "zoomOut", onClick: () => this.view?.zoomOut() }),
      button({ icon: "plus", command: "zoomIn", onClick: () => this.view?.zoomIn() }),
    ];
    this.rotateButtons = [
      button({ icon: "rotate-ccw", command: "rotateLeft", onClick: () => this.view?.rotate(-90) }),
      button({ icon: "rotate-cw", command: "rotateRight", onClick: () => this.view?.rotate(90) }),
    ];
    this.searchInput = this.searchField();
    this.searchOptions = button({
      icon: "more",
      title: "Opções de busca",
      size: "sm",
      attrs: { "aria-haspopup": "menu", "aria-expanded": "false" },
      onClick: () => this.searchMenu(),
    });
    this.matchesButton = button({
      icon: "list-search",
      title: "Lista de ocorrências",
      size: "sm",
      attrs: { "aria-pressed": "false" },
      onClick: () => this.view?.toggleMatches(),
    });
    this.searchBox = el("div", { class: "search-box", attrs: { role: "search" } }, [
      icon("search", 16),
      this.searchInput,
      this.searchCount,
      button({
        icon: "chevron-up",
        command: "findPrevious",
        size: "sm",
        onClick: () => this.findNext(true),
      }),
      button({
        icon: "chevron-down",
        command: "findNext",
        size: "sm",
        onClick: () => this.findNext(false),
      }),
      this.matchesButton,
      this.searchOptions,
      this.searchNote,
    ]);
    this.searchButton = button({
      icon: "search",
      command: "find",
      class: "search-toggle",
      attrs: { "aria-expanded": "false" },
      onClick: () => (this.searchOpen ? this.closeSearch() : this.focusSearch()),
    });
    this.saveButton = button({
      icon: "save",
      command: "save",
      variant: "soft",
      onClick: () => this.actions.save(),
    });
    this.printButton = button({
      icon: "printer",
      command: "print",
      onClick: () => this.actions.print(),
    });
    this.annotateButton = button({
      icon: "highlighter",
      command: "annotate",
      attrs: { "aria-pressed": "false" },
      // `detail` é zero no botão acionado pelo teclado, que segue para a barra que se abriu.
      onClick: ({ detail }) => this.view?.toggleAnnotations({ byKeyboard: detail === 0 }),
    });
    this.attachmentsButton = button({
      icon: "paperclip",
      command: "attachments",
      class: "attachments-button",
      onClick: () => this.view?.setDrawer(!this.view.state.drawerOpen),
    });
    this.attachmentsButton.classList.remove("btn-icon");
    this.attachmentsButton.append(this.attachmentsLabel, this.attachmentsBadge);
    this.moreButton = button({
      icon: "more",
      title: "Mais opções",
      attrs: { "aria-haspopup": "menu", "aria-expanded": "false" },
      onClick: () => this.moreMenu(),
    });

    const history = piece([this.backButton, this.forwardButton]);
    const pageButtons = [this.previousButton, this.nextButton];
    const rotation = piece([el("span", { class: "divider" }), ...this.rotateButtons]);
    this.pieces = [
      { hide: (hidden) => this.attachmentsLabel.toggleAttribute("hidden", hidden) },
      // Sem linhas próprias: "Imprimir…" está sempre no menu.
      { hide: (hidden) => this.printButton.toggleAttribute("hidden", hidden) },
      {
        hide: (hidden) => rotation.toggleAttribute("hidden", hidden),
        entries: () => [
          commandEntry("rotateLeft", {
            icon: "rotate-ccw",
            run: () => this.view?.rotate(-90),
          }),
          commandEntry("rotateRight", { icon: "rotate-cw", run: () => this.view?.rotate(90) }),
        ],
      },
      { hide: (hidden) => this.collapseSearch(hidden) },
      {
        hide: (hidden) => {
          for (const node of this.zoomButtons) node.toggleAttribute("hidden", hidden);
        },
        entries: () => [
          commandEntry("zoomIn", { icon: "plus", run: () => this.view?.zoomIn() }),
          commandEntry("zoomOut", { icon: "minus", run: () => this.view?.zoomOut() }),
        ],
      },
      {
        hide: (hidden) => this.annotateButton.toggleAttribute("hidden", hidden),
        entries: () => [
          commandEntry("annotate", {
            icon: "highlighter",
            kind: "toggle",
            checked: this.view?.state.annotating === true,
            disabled: this.annotateButton.disabled,
            run: () => this.view?.toggleAnnotations(),
          }),
        ],
      },
      // Sem linhas próprias: "Salvar" está sempre no menu.
      {
        hide: (hidden) => {
          this.saveCrowded = hidden;
          this.renderSave();
        },
      },
      {
        hide: (hidden) => history.toggleAttribute("hidden", hidden),
        entries: () => [
          commandEntry("back", {
            icon: "arrow-left",
            disabled: !this.view?.state.canGoBack,
            run: () => this.view?.goBack(),
          }),
          commandEntry("forward", {
            icon: "arrow-right",
            disabled: !this.view?.state.canGoForward,
            run: () => this.view?.goForward(),
          }),
        ],
      },
      {
        hide: (hidden) => {
          for (const node of pageButtons) node.toggleAttribute("hidden", hidden);
        },
        entries: () => [
          commandEntry("previousPage", {
            icon: "chevron-left",
            disabled: this.previousButton.disabled,
            run: () => this.view?.previousPage(),
          }),
          commandEntry("nextPage", {
            icon: "chevron-right",
            disabled: this.nextButton.disabled,
            run: () => this.view?.nextPage(),
          }),
        ],
      },
    ];

    const [zoomOut, zoomIn] = this.zoomButtons;
    this.root = el(
      "div",
      { class: "toolbar", attrs: { role: "toolbar", "aria-label": "Documento" } },
      [
        el("div", { class: "toolbar-group" }, [
          this.sidebarButton,
          el("span", { class: "divider" }),
          history,
          this.previousButton,
          el("div", { class: "page-field" }, [this.pageInput, this.pageTotal, this.pageNote]),
          this.nextButton,
        ]),
        el("div", { class: "toolbar-group" }, [zoomOut, this.zoomButton, zoomIn, rotation]),
        el("div", { class: "toolbar-spacer" }),
        el("div", { class: "toolbar-group" }, [
          this.searchButton,
          this.searchBox,
          this.annotateButton,
          this.saveButton,
          this.printButton,
          this.attachmentsButton,
          this.moreButton,
        ]),
        this.searchSpoken,
      ],
    );
    this.root.addEventListener("click", (event) => this.returnToDocument(event));
    this.watchPress();
    this.collapseSearch(false);
    this.render();
    new ResizeObserver(() => this.fit()).observe(this.root);
  }

  private pageField(): HTMLInputElement {
    return el("input", {
      class: "page-input",
      attrs: {
        type: "text",
        "aria-label": "Página atual",
        "aria-describedby": "page-total",
        autocomplete: "off",
        spellcheck: "false",
      },
      on: {
        keydown: (event) => {
          if (event.key === "Enter") this.submitPage();
          else if (event.key === "Escape") this.view?.focus();
        },
        input: () => this.rejectPage(""),
        blur: () => {
          this.rejectPage("");
          this.render();
        },
        focus: () => this.pageInput.select(),
      },
    });
  }

  private searchField(): HTMLInputElement {
    return el("input", {
      class: "search-input",
      attrs: {
        type: "search",
        placeholder: "Buscar no documento",
        "aria-label": "Buscar no documento",
        spellcheck: "false",
      },
      on: {
        input: () => this.searchTyped(),
        focus: () => this.render(),
        blur: () => this.render(),
        keydown: (event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            this.view?.find(this.searchInput.value, { again: true, previous: event.shiftKey });
          } else if (event.key === "ArrowDown") {
            event.preventDefault();
            this.view?.focusMatches();
          } else if (event.key === "Escape") {
            event.preventDefault();
            this.closeSearch();
          }
        },
      },
    });
  }

  /** Quem clicou na barra continua lendo: PageDown e espaço são do documento de novo. */
  private returnToDocument(event: MouseEvent): void {
    // `detail` conta os cliques do mouse; o botão acionado pelo teclado fica com o foco.
    if (event.detail === 0) return;
    const control = (event.target as Element).closest("button");
    if (!control || control.hasAttribute("aria-haspopup") || control === this.searchButton) return;
    this.view?.focus();
  }

  // ── Página ────────────────────────────────────────────────────────────────

  focusPage(): void {
    this.pageInput.focus();
    this.pageInput.select();
  }

  private submitPage(): void {
    const { view } = this;
    if (!view) return;
    const text = this.pageInput.value.trim();
    if (text === "" || view.goToLabel(text)) {
      view.focus();
      return;
    }
    const { pages } = view.state;
    this.rejectPage(
      pages === 1
        ? "Este documento só tem uma página."
        : `Não há página “${text}”. Digite um número de 1 a ${pages}.`,
    );
    this.pageInput.select();
  }

  /** Marca o campo de página como inválido, com o motivo; sem motivo, desfaz. */
  private rejectPage(reason: string): void {
    this.pageNote.textContent = reason;
    this.pageInput.setAttribute("aria-invalid", String(reason !== ""));
    this.renderRows();
  }

  // ── Busca ─────────────────────────────────────────────────────────────────

  focusSearch(): void {
    this.searchOpen = true;
    this.renderSearchBox();
    this.searchInput.focus();
    this.searchInput.select();
    this.render();
  }

  private closeSearch(): void {
    this.searchInput.value = "";
    this.view?.clearFind();
    // O foco sai antes de o campo sumir: senão ele se perde no caminho.
    this.view?.focus();
    this.searchOpen = false;
    this.renderSearchBox();
    this.render();
  }

  private collapseSearch(collapsed: boolean): void {
    this.searchCollapsed = collapsed;
    // Quem está digitando não pode perder o campo porque a janela encolheu.
    if (collapsed && this.searchBox.contains(document.activeElement)) this.searchOpen = true;
    this.renderSearchBox();
  }

  private renderSearchBox(): void {
    const floating = this.searchCollapsed && this.searchOpen;
    this.searchBox.classList.toggle("floating", floating);
    this.searchBox.hidden = this.searchCollapsed && !this.searchOpen;
    this.searchButton.hidden = !this.searchCollapsed;
    this.searchButton.classList.toggle("active", floating);
    this.searchButton.setAttribute("aria-expanded", String(floating));
    this.renderRows();
  }

  /**
   * O campo de busca que não coube e o recado de um campo ganham linha própria, e a barra
   * cresce: por cima do que vem abaixo, eles cobririam os botões da gaveta e o aviso de
   * assinatura. Com o botão do mouse apertado ela não encolhe: o aperto tira o foco do campo,
   * o recado some, e o que se está clicando sairia de baixo do ponteiro.
   */
  private renderRows(): void {
    const floating = this.searchBox.classList.contains("floating");
    const noted =
      this.pageNote.textContent !== "" || (!floating && this.searchNote.textContent !== "");
    for (const [row, shown] of [
      ["with-search", floating],
      ["with-note", noted],
    ] as const) {
      if (shown || !this.pressing) this.root.classList.toggle(row, shown);
    }
  }

  private watchPress(): void {
    window.addEventListener("pointerdown", () => (this.pressing = true), true);
    for (const type of ["pointerup", "pointercancel"]) {
      // Depois do clique, que o navegador só dispara em seguida.
      window.addEventListener(type, () => window.setTimeout(() => this.release()), true);
    }
  }

  private release(): void {
    this.pressing = false;
    this.renderRows();
  }

  /** Busca `text` no documento, como se tivesse sido digitado. */
  search(text: string): void {
    this.focusSearch();
    this.searchInput.value = text;
    this.searchTyped();
  }

  private searchTyped(): void {
    this.view?.find(this.searchInput.value, { again: false, previous: false });
  }

  findNext(previous: boolean): void {
    if (this.searchInput.value.trim().length === 0) {
      this.focusSearch();
      return;
    }
    this.view?.find(this.searchInput.value, { again: true, previous });
  }

  // ── Estado ────────────────────────────────────────────────────────────────

  bind(view: ToolbarView | null): void {
    // O menu aberto fala da aba que saiu.
    closeMenu();
    this.view = view;
    this.searchInput.value = view?.state.find.query ?? "";
    this.searchOpen = this.searchInput.value !== "";
    this.searchBox.classList.remove("not-found");
    this.rejectPage("");
    this.renderSearchBox();
    this.render();
  }

  /** Relê o estado da aba ativa. */
  render(): void {
    const { view } = this;
    if (!view) return;
    const { state } = view;
    const { loaded } = state;
    this.root.classList.toggle("disabled", !loaded);
    for (const control of [
      ...this.zoomButtons,
      ...this.rotateButtons,
      this.zoomButton,
      this.pageInput,
      this.searchButton,
      this.matchesButton,
      this.sidebarButton,
      this.annotateButton,
      this.saveButton,
      this.printButton,
      this.attachmentsButton,
    ]) {
      control.disabled = !loaded;
    }
    this.backButton.disabled = !loaded || !state.canGoBack;
    this.forwardButton.disabled = !loaded || !state.canGoForward;
    this.previousButton.disabled = !loaded || state.page <= 1;
    this.nextButton.disabled = !loaded || state.page >= state.pages;
    this.renderPage(view);
    this.zoomText.textContent = formatZoom(state.scale);
    this.zoomButton.setAttribute("aria-label", `Zoom: ${formatZoom(state.scale)}`);
    this.zoomButton.title = "Zoom";
    this.sidebarButton.classList.toggle("active", state.sidebarShown);
    this.sidebarButton.setAttribute("aria-expanded", String(state.sidebarShown));
    this.annotateButton.classList.toggle("active", state.annotating);
    this.annotateButton.ariaPressed = String(state.annotating);
    this.renderSave();
    this.renderSearch(view);
    this.renderAttachments(view);
    this.fit();
  }

  /** O botão de salvar só existe enquanto há alteração por salvar. */
  private renderSave(): void {
    const hidden = this.saveCrowded || !this.view?.state.modified;
    // Acionado pelo teclado, ele tinha o foco, e some com a alteração já salva.
    const focused = document.activeElement === this.saveButton;
    this.saveButton.hidden = hidden;
    if (hidden && focused) this.view?.focus();
  }

  /** `4` e `de 30`; com rótulo de página, `iv` e `(4 de 30)`. */
  private renderPage({ state }: ToolbarView): void {
    const number = String(state.page);
    const label = state.pageLabel ?? number;
    if (document.activeElement !== this.pageInput) {
      this.pageInput.value = state.loaded ? label : "";
    }
    this.pageTotal.textContent = !state.loaded
      ? ""
      : label === number
        ? `de ${state.pages}`
        : `(${number} de ${state.pages})`;
  }

  private renderSearch({ state, findOptions }: ToolbarView): void {
    const { status, current, total, searching: counting } = state.find;
    const narrowing = narrowingNames(findOptions);
    this.searchOptions.classList.toggle("active", narrowing.length > 0);
    const options = ["Opções de busca", narrowing.join(", ")];
    this.searchOptions.title = options.filter(Boolean).join(": ");
    this.searchOptions.setAttribute("aria-label", this.searchOptions.title);
    const listed = state.sidebarShown && state.sidebarSection === MATCHES;
    this.matchesButton.classList.toggle("active", listed);
    this.matchesButton.setAttribute("aria-pressed", String(listed));
    const searching = this.searchInput.value.trim() !== "";
    const textless = state.hasText === false;
    // Enquanto a próxima busca corre, vale o que a anterior disse: a barra não pisca a cada
    // letra digitada.
    const still = status === "pending" && this.searchBox.classList.contains("not-found");
    const missing = searching && !textless && (status === "not_found" || still);
    this.searchBox.classList.toggle("not-found", missing);
    this.searchCount.textContent = searching && !textless ? countText(status, current, total) : "";
    // O aviso vem antes da tentativa: quem abre a busca num PDF digitalizado já fica sabendo.
    const focused = document.activeElement === this.searchInput;
    const message =
      textless && (searching || focused)
        ? NO_TEXT_TO_SEARCH
        : missing
          ? missingText(narrowing)
          : "";
    if (this.searchNote.textContent !== message) this.searchNote.textContent = message;
    const settled = searching && !textless && !counting && current > 0;
    const spoken = settled ? `Ocorrência ${current} de ${total}` : "";
    if (this.searchSpoken.textContent !== spoken) this.searchSpoken.textContent = spoken;
    this.renderRows();
  }

  private renderAttachments({ state }: ToolbarView): void {
    const count = state.attachmentCount ?? 0;
    const failed = state.attachmentsFailed;
    const node = this.attachmentsButton;
    node.classList.toggle("active", state.drawerOpen);
    node.classList.toggle("has-attachments", count > 0);
    node.classList.toggle("failed", failed);
    node.setAttribute("aria-expanded", String(state.drawerOpen));
    const badge = failed ? "!" : count > 0 ? String(count) : "";
    const spoken = failed ? "não foi possível ler" : badge;
    node.setAttribute(
      "aria-label",
      spoken === "" ? "Anexos do documento" : `Anexos do documento: ${spoken}`,
    );
    this.attachmentsBadge.textContent = badge;
    this.attachmentsBadge.hidden = badge === "";
  }

  // ── Falta de espaço ───────────────────────────────────────────────────────

  /** Tira da barra o que não cabe, um conjunto por vez, e devolve o que voltou a caber. */
  private fit(): void {
    const width = this.root.clientWidth;
    if (width === 0) return;
    const key = [
      width,
      this.pageTotal.textContent,
      this.zoomText.textContent,
      this.attachmentsBadge.textContent,
      this.view?.state.modified,
    ].join("|");
    if (key === this.measured) return;
    this.measured = key;
    this.hiddenPieces = 0;
    for (const { hide } of this.pieces) hide(false);
    for (const { hide } of this.pieces) {
      if (!this.overflows()) return;
      hide(true);
      this.hiddenPieces += 1;
    }
  }

  private overflows(): boolean {
    const edge = this.root.getBoundingClientRect().right;
    const padding = Number.parseFloat(getComputedStyle(this.root).paddingRight);
    return this.moreButton.getBoundingClientRect().right > edge - padding + 0.5;
  }

  // ── Menus ─────────────────────────────────────────────────────────────────

  private zoomMenu(): void {
    const { view } = this;
    if (!view) return;
    const current = view.state.scaleValue;
    const choice = (value: string, iconName?: IconName) => ({
      ...(iconName ? { icon: iconName } : {}),
      checked: current === value,
      run: () => view.setScale(value),
    });
    showMenu(this.zoomButton, [
      commandEntry("fitWidth", choice("page-width", "fit-width")),
      commandEntry("fitPage", choice("page-fit", "fit-page")),
      { label: "Automático", ...choice("auto") },
      commandEntry("actualSize", choice("page-actual")),
      { separator: true },
      ...ZOOM_PRESETS.map((scale) => ({ label: formatZoom(scale), ...choice(String(scale)) })),
    ]);
  }

  private searchMenu(): void {
    const { view } = this;
    if (!view) return;
    const toggle = (option: keyof FindOptions): MenuEntry => ({
      label: FIND_OPTION_NAMES[option],
      kind: "toggle",
      checked: view.findOptions[option],
      run: () => view.setFindOption(option, !view.findOptions[option]),
    });
    showMenu(this.searchOptions, [
      ...FIND_RESTRICTIONS.map(toggle),
      { separator: true },
      toggle("highlightAll"),
    ]);
  }

  private moreMenu(): void {
    const { view } = this;
    if (!view) return;
    const { state } = view;
    const disabled = !state.loaded;
    const { ScrollMode, SpreadMode } = viewerLib;
    const scroll = (label: string, mode: number): MenuEntry => ({
      label,
      disabled,
      checked: state.scrollMode === mode,
      run: () => view.setScrollMode(mode),
    });
    const spread = (label: string, mode: number): MenuEntry => ({
      label,
      disabled,
      checked: state.spreadMode === mode,
      run: () => view.setSpreadMode(mode),
    });
    const signatures: MenuEntry[] = state.signed
      ? [
          {
            label: "Assinaturas digitais",
            icon: "signature",
            run: () => void view.showSignatures(),
          },
        ]
      : [];
    const overflow = this.pieces
      .slice(0, this.hiddenPieces)
      .flatMap((hidden) => hidden.entries?.() ?? []);
    showMenu(this.moreButton, [
      ...overflow.map((entry) => ({ ...entry, disabled: disabled || isDisabled(entry) })),
      ...(overflow.length > 0 ? [{ separator: true } as const] : []),
      commandEntry("open", { icon: "folder-open", run: () => this.actions.open() }),
      commandEntry("save", {
        icon: "save",
        disabled: !state.canSave,
        run: () => void this.actions.save(),
      }),
      commandEntry("saveCopy", { icon: "download", run: () => this.actions.saveCopy() }),
      commandEntry("print", { icon: "printer", disabled, run: () => this.actions.print() }),
      commandEntry("extractPages", {
        icon: "scissors",
        disabled,
        run: () => this.actions.extractPages(),
      }),
      commandEntry("joinFiles", { icon: "merge", run: () => this.actions.joinFiles() }),
      {
        label: "Mostrar na pasta",
        icon: "folder-open",
        disabled: view.info.path === null,
        run: () => this.actions.showInFolder(),
      },
      commandEntry("properties", { icon: "info", disabled, run: () => void view.properties() }),
      ...signatures,
      commandEntry("bookmark", {
        icon: "bookmark",
        kind: "toggle",
        disabled,
        checked: state.bookmarked,
        run: () => view.toggleBookmark(),
      }),
      { separator: true },
      { heading: "Rolagem" },
      scroll("Vertical", ScrollMode.VERTICAL),
      scroll("Horizontal", ScrollMode.HORIZONTAL),
      scroll("Em grade", ScrollMode.WRAPPED),
      scroll("Uma página por vez", ScrollMode.PAGE),
      { separator: true },
      { heading: "Páginas lado a lado" },
      spread("Nenhuma", SpreadMode.NONE),
      spread("Ímpares à esquerda", SpreadMode.ODD),
      spread("Pares à esquerda", SpreadMode.EVEN),
      { separator: true },
      {
        label: "Leitura noturna",
        icon: "moon",
        kind: "toggle",
        disabled,
        checked: state.nightMode,
        run: () => view.setNightMode(!state.nightMode),
      },
      commandEntry("fullscreen", {
        icon: "maximize",
        run: () => this.actions.toggleFullscreen(),
      }),
    ]);
  }
}

/** Um recado da barra, anunciado quando aparece. */
function note(): HTMLElement {
  return el("div", { class: "toolbar-note", attrs: { role: "status" } });
}

function piece(children: HTMLElement[]): HTMLElement {
  return el("div", { class: "toolbar-piece" }, children);
}

function isDisabled(entry: MenuEntry): boolean {
  return "disabled" in entry && entry.disabled === true;
}

/** O filtro ligado e esquecido é o motivo mais comum de não achar o que está na página. */
function missingText(narrowing: string[]): string {
  if (narrowing.length > 1) return "Nenhum resultado com as opções ligadas.";
  const [only] = narrowing;
  return only ? `Nenhum resultado com “${only}”.` : "Nenhum resultado.";
}

function countText(status: string, current: number, total: number): string {
  if (status === "idle") return "";
  if (status === "not_found") return "0";
  return total > 0 ? `${current} de ${total}` : "…";
}
