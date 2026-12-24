// A casca do webview: abas, tela inicial, barra de ferramentas, atalhos e a chegada de
// documentos — pelo seletor, pelos recentes e pelo que o Rust entrega (linha de comando,
// arrastar e soltar, segunda instância).

import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { BLOCKED_KEYS, type CommandsOf, commandOf, isCommandOf, shortcutText } from "./commands";
import { copyText, installContextMenu } from "./context-menu";
import { DocumentView } from "./document-view";
import { clear, el } from "./dom";
import { icon } from "./icons";
import {
  clearRecent,
  closeDocument,
  type DocumentInfo,
  type OpenOutcome,
  onCloseRequested,
  onDocumentsOpened,
  openRecent,
  pickDocuments,
  type RecentEntry,
  recentDocuments,
  showInFolder,
  takePendingDocuments,
  toFailure,
} from "./ipc";
import { viewerLib } from "./pdfjs";
import { focusOwnsKey, type ScrollGesture, scrollDocument } from "./reading-keys";
import { focusNextArea } from "./regions";
import { WindowCloser } from "./saving";
import { comboOf } from "./shortcuts";
import { cycleIndex, indexAfterClose, insertionIndex } from "./tab-order";
import { applyTheme, currentTheme } from "./theme";
import { Toolbar, type ToolbarActions } from "./toolbar";
import {
  button,
  hasLayer,
  type MenuEntry,
  mountToasts,
  setFocusHome,
  toast,
  withProgress,
} from "./ui";

const APP_NAME = "Violeta PDF";

export class App {
  private readonly views: DocumentView[] = [];
  private active: DocumentView | null = null;
  private readonly tabs = el("div", {
    class: "tabs",
    attrs: { role: "tablist", "aria-label": "Documentos" },
  });
  private readonly stage = el("main", { class: "stage" });
  private readonly welcome = el("div", { class: "welcome" });
  private readonly dropOverlay = el(
    "div",
    { class: "drop-overlay", attrs: { "aria-hidden": "true" } },
    [
      el("div", { class: "drop-card" }, [
        icon("file-pdf", 40),
        el("strong", { text: "Solte para abrir" }),
      ]),
    ],
  );
  private readonly actions: ToolbarActions = {
    open: () => void this.pick(),
    save: () => this.active?.saver.save(),
    saveCopy: () => void this.active?.saver.saveCopy(),
    showInFolder: () => void this.showInFolder(),
    print: () => void this.active?.print(),
    toggleFullscreen: () => void toggleFullscreen(),
  };
  private readonly closer = new WindowCloser<DocumentView>(
    () => this.views,
    () => this.active,
    (view) => this.activate(view),
  );
  private windowTitle = "";
  private readonly toolbar: Toolbar;
  private readonly themeButton: HTMLButtonElement;

  constructor(private readonly mount: HTMLElement) {
    this.toolbar = new Toolbar(this.actions);
    this.themeButton = button({
      icon: "sun",
      title: "Alternar tema",
      onClick: () => this.toggleTheme(),
    });
    this.renderThemeButton();
  }

  async start(): Promise<void> {
    this.mount.append(
      el("div", { class: "shell" }, [
        el("header", { class: "topbar" }, [
          el("div", { class: "brand" }, [
            el("span", { class: "brand-mark" }, [icon("paperclip", 16)]),
            el("span", { class: "brand-name", text: "Violeta" }),
          ]),
          this.tabs,
          button({
            icon: "plus",
            command: "open",
            title: "Abrir PDF em nova aba",
            class: "tab-new",
            onClick: () => void this.pick(),
          }),
          el("div", { class: "topbar-spacer" }),
          this.themeButton,
          button({
            icon: "maximize",
            command: "fullscreen",
            onClick: () => void toggleFullscreen(),
          }),
        ]),
        this.toolbar.root,
        this.stage,
      ]),
      this.dropOverlay,
    );
    this.stage.append(this.welcome);
    mountToasts();
    setFocusHome(() => this.active?.focus());
    window.addEventListener("keydown", (event) => this.onKey(event));
    // Como a pessoa anda pela janela: o estilo mostra o contorno do documento só a quem usa
    // o teclado para isso.
    window.addEventListener("pointerdown", () => markNavigation("pointer"), true);
    this.stage.addEventListener("click", (event) => this.returnToDocument(event));
    installContextMenu({
      activeView: () => this.active,
      tabEntries: (id) => this.tabEntries(id),
      search: (text) => this.toolbar.search(text),
    });
    await this.listenForDrops();
    await onDocumentsOpened((outcome) => this.receive(outcome));
    await onCloseRequested(() => void this.closer.run());
    this.receive(await takePendingDocuments());
    await this.refresh();
  }

  // ── Documentos ────────────────────────────────────────────────────────────

  private receive(outcome: OpenOutcome): void {
    for (const failure of outcome.failed) {
      toast("error", `${failure.name}: ${toFailure(failure.error).message}`);
    }
    outcome.opened.forEach((info, position) => {
      this.add(info, position === outcome.opened.length - 1);
    });
    if (outcome.opened.length > 0) void this.refreshRecent();
  }

  private add(info: DocumentInfo, activate: boolean): void {
    const view = new DocumentView(info, {
      openDocument: (opened) => this.add(opened, true),
      changed: (changed) => this.changed(changed),
      close: (closing) => void this.close(closing),
    });
    const parent =
      info.parentId === null ? -1 : this.views.findIndex((v) => v.info.id === info.parentId);
    this.views.splice(insertionIndex(parent >= 0 ? parent : null, this.views.length), 0, view);
    this.stage.append(view.root);
    if (activate || !this.active) this.activate(view);
    else void this.refresh();
    void view.load();
  }

  private activate(view: DocumentView | null): void {
    this.active = view;
    for (const v of this.views) v.root.classList.toggle("active", v === view);
    this.toolbar.bind(view);
    view?.focus();
    void this.refresh();
  }

  /** Fecha a aba; `false` se a pessoa preferiu mantê-la, com o que há nela por salvar. */
  private async close(view: DocumentView): Promise<boolean> {
    if (!this.views.includes(view)) return true;
    // A pergunta é sobre o que está na tela.
    if (view.state.modified && view !== this.active) this.activate(view);
    if (!(await view.saver.confirmClose())) return false;
    const index = this.views.indexOf(view);
    if (index < 0) return true;
    this.views.splice(index, 1);
    if (this.active === view) {
      const next = indexAfterClose(index, this.views.length + 1);
      this.activate(next === null ? null : (this.views[next] ?? null));
    } else {
      void this.refresh();
    }
    try {
      await view.destroy();
    } finally {
      // O documento já sumiu da interface; a falha de liberar os bytes só pesa na memória.
      await closeDocument(view.info.id).catch(() => undefined);
    }
    return true;
  }

  /**
   * Fecha `closing` um a um; a aba `keep` fica à vista se a ativa estiver entre elas. Desistir
   * de fechar uma delas para ali: ela fica à vista, e as seguintes não se fecham.
   */
  private async closeAll(closing: DocumentView[], keep: DocumentView): Promise<void> {
    const home = this.active && !closing.includes(this.active) ? this.active : keep;
    if (this.active !== home) this.activate(home);
    for (const view of closing) {
      if (!(await this.close(view))) return;
    }
    // Perguntar sobre uma aba a trouxe para a frente.
    if (this.active !== home && this.views.includes(home)) this.activate(home);
  }

  private tabEntries(id: number): MenuEntry[] {
    const index = this.views.findIndex((view) => view.info.id === id);
    const view = this.views[index];
    if (!view) return [];
    const { path } = view.info;
    const others = this.views.filter((other) => other !== view);
    const right = this.views.slice(index + 1);
    return [
      {
        label: "Fechar",
        icon: "x",
        ...(view === this.active ? { shortcut: shortcutText("closeTab") } : {}),
        run: () => void this.close(view),
      },
      {
        label: "Fechar as outras",
        disabled: others.length === 0,
        run: () => void this.closeAll(others, view),
      },
      {
        label: "Fechar as da direita",
        disabled: right.length === 0,
        run: () => void this.closeAll(right, view),
      },
      { separator: true },
      {
        label: "Mostrar na pasta",
        icon: "folder-open",
        disabled: path === null,
        run: () => void this.showInFolder(view),
      },
      {
        label: "Copiar caminho",
        icon: "copy",
        disabled: path === null,
        run: () => void copyText(path ?? "", "Caminho copiado."),
      },
    ];
  }

  private changed(view: DocumentView): void {
    if (view === this.active) {
      this.toolbar.render();
      this.renderTitle();
    }
    this.renderTabs();
  }

  // ── Comandos ──────────────────────────────────────────────────────────────

  private async pick(): Promise<void> {
    try {
      this.receive(await withProgress("Abrindo…", pickDocuments()));
    } catch (error) {
      toast("error", toFailure(error).message);
    }
  }

  private async openRecentAt(index: number): Promise<void> {
    try {
      this.add(await withProgress("Abrindo…", openRecent(index)), true);
      await this.refreshRecent();
    } catch (error) {
      toast("error", toFailure(error).message);
      await this.refreshRecent();
    }
  }

  private async showInFolder(view = this.active): Promise<void> {
    if (!view) return;
    try {
      await showInFolder(view.info.id);
    } catch (error) {
      toast("error", toFailure(error).message);
    }
  }

  private toggleTheme(): void {
    applyTheme(currentTheme() === "dark" ? "light" : "dark");
    this.renderThemeButton();
  }

  private renderThemeButton(): void {
    const dark = currentTheme() === "dark";
    this.themeButton.replaceChildren(icon(dark ? "sun" : "moon"));
    const name = dark ? "Tema claro" : "Tema escuro";
    this.themeButton.title = name;
    this.themeButton.setAttribute("aria-label", name);
  }

  // ── Renderização ──────────────────────────────────────────────────────────

  private async refresh(): Promise<void> {
    const empty = this.views.length === 0;
    this.welcome.hidden = !empty;
    this.toolbar.root.hidden = empty;
    this.renderTabs();
    this.renderTitle();
    if (empty) await this.refreshRecent();
  }

  private renderTitle(): void {
    const view = this.active;
    const title = view
      ? `${view.state.modified ? "• " : ""}${view.info.name} · ${APP_NAME}`
      : APP_NAME;
    if (title === this.windowTitle) return;
    this.windowTitle = title;
    document.title = title;
    void getCurrentWindow()
      .setTitle(title)
      .catch(() => undefined);
  }

  private renderTabs(): void {
    clear(this.tabs);
    for (const view of this.views) {
      const active = view === this.active;
      const count = view.state.attachmentCount ?? 0;
      const tab = el(
        "div",
        {
          class: `tab${active ? " active" : ""}`,
          title: view.info.path ?? `${view.info.name} (anexo)`,
          dataset: { doc: String(view.info.id) },
          attrs: { role: "tab", "aria-selected": String(active), tabindex: active ? "0" : "-1" },
          on: {
            click: () => this.activate(view),
            auxclick: (event) => {
              if (event.button === 1) void this.close(view);
            },
          },
        },
        [
          el("span", { class: "tab-icon" }, [
            icon(view.info.parentId === null ? "file-pdf" : "paperclip", 15),
          ]),
          unsavedMark(view),
          el("span", { class: "tab-name", text: view.info.name }),
          count > 0 ? el("span", { class: "tab-dot", title: `${count} anexo(s)` }) : null,
          button({
            icon: "x",
            title: "Fechar (Ctrl+W)",
            size: "sm",
            class: "tab-close",
            onClick: (event) => {
              event.stopPropagation();
              void this.close(view);
            },
          }),
        ],
      );
      this.tabs.append(tab);
    }
    this.tabs.querySelector(".tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  private async refreshRecent(): Promise<void> {
    if (this.views.length > 0) return;
    let recent: RecentEntry[] = [];
    try {
      recent = await recentDocuments();
    } catch (error) {
      toast("error", toFailure(error).message);
    }
    this.renderWelcome(recent);
  }

  private renderWelcome(recent: RecentEntry[]): void {
    clear(this.welcome);
    const features: Array<[Parameters<typeof icon>[0], string]> = [
      ["paperclip", "Anexos embutidos"],
      ["search", "Busca no texto"],
      ["layers", "Miniaturas e sumário"],
      ["lock", "PDFs protegidos"],
    ];
    this.welcome.append(
      el("div", { class: "welcome-hero" }, [
        el("div", { class: "hero-mark" }, [icon("file-pdf", 44)]),
        el("h1", { class: "hero-title" }, [el("span", { text: "Violeta" })]),
        el("p", { class: "hero-tagline", text: "Leia o PDF — e tudo o que vem dentro dele." }),
        el("div", { class: "hero-actions" }, [
          button({
            label: "Abrir PDF",
            icon: "folder-open",
            variant: "primary",
            onClick: () => void this.pick(),
          }),
          el("span", { class: "hero-hint" }, [
            "ou arraste arquivos para a janela · ",
            el("kbd", { text: "Ctrl" }),
            "+",
            el("kbd", { text: "O" }),
          ]),
        ]),
        el(
          "ul",
          { class: "feature-chips" },
          features.map(([name, label]) =>
            el("li", {}, [icon(name, 15), el("span", { text: label })]),
          ),
        ),
      ]),
    );
    if (recent.length === 0) return;
    this.welcome.append(
      el("section", { class: "recent" }, [
        el("header", { class: "recent-header" }, [
          el("h2", {}, [icon("clock", 16), el("span", { text: "Recentes" })]),
          button({
            label: "Limpar",
            size: "sm",
            onClick: () =>
              void clearRecent()
                .then(() => this.refreshRecent())
                .catch((error: unknown) => toast("error", toFailure(error).message)),
          }),
        ]),
        el(
          "ul",
          { class: "recent-list" },
          recent.map((entry, index) =>
            el("li", {}, [
              el(
                "button",
                {
                  class: "recent-item",
                  attrs: { type: "button" },
                  title: `${entry.folder}\\${entry.name}`,
                  on: { click: () => void this.openRecentAt(index) },
                },
                [
                  el("span", { class: "recent-icon" }, [icon("file-pdf", 20)]),
                  el("span", { class: "recent-text" }, [
                    el("span", { class: "recent-name", text: entry.name }),
                    el("span", { class: "recent-folder", text: entry.folder }),
                  ]),
                  icon("chevron-right", 16),
                ],
              ),
            ]),
          ),
        ),
      ]),
    );
  }

  // ── Entrada ───────────────────────────────────────────────────────────────

  /** O overlay de soltar; o arquivo em si é aberto pelo Rust, que recebe o evento. */
  private async listenForDrops(): Promise<void> {
    await getCurrentWebview().onDragDropEvent((event) => {
      const type = event.payload.type;
      this.dropOverlay.classList.toggle("visible", type === "enter" || type === "over");
    });
  }

  /** O que cada comando que dispensa documento faz. */
  private readonly appCommands: Record<CommandsOf<"app">, () => void> = {
    open: () => this.actions.open(),
    nextTab: () => this.cycle(1),
    previousTab: () => this.cycle(-1),
    nextArea: () => focusNextArea(this.mount, 1),
    previousArea: () => focusNextArea(this.mount, -1),
    fullscreen: () => this.actions.toggleFullscreen(),
  };

  /** O que cada comando faz no documento ativo. */
  private readonly documentCommands: Record<CommandsOf<"document">, (view: DocumentView) => void> =
    {
      save: () => void this.actions.save(),
      saveCopy: () => this.actions.saveCopy(),
      print: () => this.actions.print(),
      properties: (view) => void view.properties(),
      closeTab: (view) => void this.close(view),
      goToPage: () => this.toolbar.focusPage(),
      back: (view) => view.goBack(),
      forward: (view) => view.goForward(),
      find: () => this.toolbar.focusSearch(),
      findNext: () => this.toolbar.findNext(false),
      findPrevious: () => this.toolbar.findNext(true),
      zoomIn: (view) => view.zoomIn(),
      zoomOut: (view) => view.zoomOut(),
      fitPage: (view) => view.setScale("page-fit"),
      actualSize: (view) => view.setScale("page-actual"),
      fitWidth: (view) => view.setScale("page-width"),
      rotateRight: (view) => view.rotate(90),
      rotateLeft: (view) => view.rotate(-90),
      sidebar: (view) => view.setSidebar(!view.state.sidebarOpen),
      attachments: (view) => view.setDrawer(!view.state.drawerOpen),
    };

  /**
   * O que cada comando de leitura faz. Devolve `false` quando deixa a tecla para o navegador,
   * que rola melhor quando o foco já está no documento.
   */
  private readonly readingCommands: Record<
    CommandsOf<"reading">,
    (view: DocumentView) => boolean | undefined
  > = {
    nextPage: (view) => void view.nextPage(),
    previousPage: (view) => void view.previousPage(),
    firstPage: (view) => void view.goToPage(1),
    lastPage: (view) => void view.goToPage(view.state.pages),
    pageDown: (view) => scroll(view, "pageDown"),
    pageUp: (view) => scroll(view, "pageUp"),
    scrollDown: (view) => scroll(view, "scrollDown"),
    scrollUp: (view) => scroll(view, "scrollUp"),
    scrollRight: (view) => scroll(view, "scrollRight"),
    scrollLeft: (view) => scroll(view, "scrollLeft"),
    selectAll: (view) => void view.selectAll(),
  };

  private onKey(event: KeyboardEvent): void {
    const combo = comboOf(event);
    if (event.key === "Tab" || event.key === "F6") markNavigation("keyboard");
    const id = commandOf(combo);
    if (id === undefined) {
      if (BLOCKED_KEYS.has(combo)) event.preventDefault();
    } else if (isCommandOf(id, "reading")) {
      // Quem já tratou a tecla — uma lista, um menu, uma caixa do pdf.js — fica com ela.
      const taken = event.defaultPrevented || hasLayer() || focusOwnsKey(event.target, combo);
      if (!taken && this.read(id)) event.preventDefault();
    } else {
      // Mesmo quando não há o que fazer, a tecla não chega ao navegador: ele imprimiria,
      // buscaria ou ampliaria a interface do app no lugar do documento.
      event.preventDefault();
      if (!hasLayer()) this.run(id);
    }
  }

  private run(id: CommandsOf<"app" | "document">): void {
    if (isCommandOf(id, "app")) this.appCommands[id]();
    else if (this.active) this.documentCommands[id](this.active);
  }

  /** Executa o comando de leitura; `false` quando a tecla fica para o navegador. */
  private read(id: CommandsOf<"reading">): boolean {
    // Sem documento lido, o Ctrl+A do navegador selecionaria os textos da interface.
    if (!this.active?.state.loaded) return id === "selectAll";
    return this.readingCommands[id](this.active) !== false;
  }

  /** O clique que leva a um ponto do documento deixa o teclado nele, para seguir lendo. */
  private returnToDocument(event: MouseEvent): void {
    if (event.detail === 0) return;
    const target = event.target as Element;
    if (target.closest(".thumb, .outline-item") && !target.closest(".outline-toggle")) {
      this.active?.focus();
    }
  }

  private cycle(delta: number): void {
    if (this.views.length === 0) return;
    const index = this.active ? this.views.indexOf(this.active) : 0;
    this.activate(this.views[cycleIndex(index, this.views.length, delta)] ?? null);
  }
}

/** O ponto na aba do documento com alterações por salvar. */
function unsavedMark(view: DocumentView): HTMLElement | null {
  if (!view.state.modified) return null;
  const label = "Alterações não salvas";
  return el("span", {
    class: view.saver.saving ? "tab-unsaved saving" : "tab-unsaved",
    title: label,
    attrs: { role: "img", "aria-label": label },
  });
}

function scroll(view: DocumentView, gesture: ScrollGesture): boolean {
  const { HORIZONTAL, PAGE } = viewerLib.ScrollMode;
  return scrollDocument(view, gesture, { horizontal: HORIZONTAL, page: PAGE });
}

function markNavigation(by: "keyboard" | "pointer"): void {
  document.documentElement.dataset.navigation = by;
}

async function toggleFullscreen(): Promise<void> {
  const window = getCurrentWindow();
  await window.setFullscreen(!(await window.isFullscreen()));
}
