// A casca do webview: abas, tela inicial, barra de ferramentas, atalhos e a chegada de
// documentos — pelo seletor, pelos recentes e pelo que o Rust entrega (linha de comando,
// arrastar e soltar, segunda instância).

import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { showAbout } from "./about-dialog";
import { appearanceEntries } from "./appearance-menu";
import { BLOCKED_KEYS, type CommandsOf, commandOf, isCommandOf, shortcutText } from "./commands";
import { copyText, installContextMenu } from "./context-menu";
import { limitCopyTo } from "./copy";
import { DocumentView } from "./document-view";
import { clear, el } from "./dom";
import { confirmForgetting } from "./forgetting";
import { oncePerFrame } from "./frame";
import { FullScreen } from "./full-screen";
import { icon } from "./icons";
import {
  clearRecent,
  closeDocument,
  type DocumentInfo,
  installUpdate,
  type OpenFailure,
  type OpenOutcome,
  onCloseRequested,
  onDocumentsOpened,
  onDocumentsOpening,
  onSettingsChanged,
  openRecent,
  pickDocuments,
  type RecentEntry,
  recentDocuments,
  removeRecent,
  restoreTabs,
  type Session,
  showInFolder,
  startSession,
  toFailure,
} from "./ipc";
import { showJoin } from "./join-dialog";
import { installLinkHint } from "./link-hint";
import { OpeningNotice } from "./opening-notice";
import { viewerLib } from "./pdfjs";
import { focusOwnsKey, type ScrollGesture, scrollDocument } from "./reading-keys";
import { recentSection } from "./recents";
import { focusNextArea } from "./regions";
import { WindowCloser } from "./saving";
import { rememberTabs } from "./session-tabs";
import { receiveSettings } from "./settings";
import { showSettings } from "./settings-dialog";
import { comboOf } from "./shortcuts";
import { showShortcuts } from "./shortcuts-dialog";
import { cycleIndex, indexAfterClose, insertionIndex, restoredOrder } from "./tab-order";
import { TabStrip } from "./tab-strip";
import { Toolbar, type ToolbarActions } from "./toolbar";
import { isTypingTarget } from "./typing-target";
import {
  button,
  commandEntry,
  hasLayer,
  type MenuEntry,
  mountToasts,
  setFocusHome,
  showMenu,
  toast,
} from "./ui";
import { Updates } from "./updates";

const APP_NAME = "Violeta PDF";

export class App {
  private readonly views: DocumentView[] = [];
  private active: DocumentView | null = null;
  private readonly tabs = new TabStrip({
    activate: (view) => this.activate(view),
    close: (view) => void this.close(view),
  });
  private readonly stage = el("main", { class: "stage" });
  private readonly welcome = el("div", { class: "welcome" });
  private readonly opening = new OpeningNotice();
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
    extractPages: () => void this.active?.extractPages(),
    joinFiles: () => void this.joinFiles(),
    present: () => this.screen.present(),
  };
  private readonly closer = new WindowCloser<DocumentView>(
    () => this.views,
    () => this.active,
    (view) => this.activate(view),
  );
  /** `null` no app que não se atualiza. */
  private updates: Updates | null = null;
  /** Quantas vezes o Rust já entregou cada documento, o que ele confere ao fechar um. */
  private readonly deliveries = new Map<number, number>();
  private windowTitle = "";
  /** Tira da tela a oferta das abas da última vez. */
  private dismissOffer: (() => void) | null = null;
  /** Tira da tela o aviso de que um recente não abriu. */
  private dismissRecentFailure: (() => void) | null = null;
  private readonly toolbar: Toolbar;
  private readonly shell = el("div", { class: "shell" });
  private readonly screen = new FullScreen(this.shell, {
    views: () => this.views,
    active: () => this.active,
  });

  constructor(private readonly mount: HTMLElement) {
    this.toolbar = new Toolbar(this.actions);
  }

  async start(): Promise<void> {
    this.shell.append(
      el("header", { class: "topbar" }, [
        el("div", { class: "brand" }, [
          el("span", { class: "brand-mark" }, [icon("paperclip", 15)]),
          el("span", { class: "brand-name", text: "Violeta" }),
        ]),
        this.tabs.root,
        button({
          icon: "plus",
          command: "open",
          title: "Abrir PDF em nova aba",
          class: "tab-new",
          onClick: () => void this.pick(),
        }),
        el("div", { class: "topbar-spacer" }),
        button({
          icon: "appearance",
          title: "Aparência",
          attrs: { "aria-haspopup": "menu", "aria-expanded": "false" },
          onClick: (event) =>
            showMenu(event.currentTarget as HTMLElement, appearanceEntries(this.active)),
        }),
        this.screen.button,
        button({
          icon: "settings",
          title: "Configurações e ajuda",
          attrs: { "aria-haspopup": "menu", "aria-expanded": "false" },
          onClick: (event) => this.showAppMenu(event.currentTarget as HTMLElement),
        }),
      ]),
      this.toolbar.root,
      this.stage,
      ...this.screen.nodes,
    );
    this.mount.append(this.shell, this.dropOverlay);
    this.stage.append(this.welcome);
    mountToasts();
    installLinkHint();
    setFocusHome(() => this.active?.focus());
    window.addEventListener("keydown", (event) => this.onKey(event));
    // Como a pessoa anda pela janela: o estilo mostra o contorno do documento só a quem usa
    // o teclado para isso.
    window.addEventListener("pointerdown", () => markNavigation("pointer"), true);
    window.addEventListener("mouseup", (event) => this.onMouseUp(event));
    this.stage.addEventListener("click", (event) => this.returnToDocument(event));
    limitCopyTo(() => this.active);
    installContextMenu({
      activeView: () => this.active,
      tabEntries: (id) => this.tabEntries(id),
      presentationEntries: () => this.screen.entries(),
      search: (text) => this.toolbar.search(text),
    });
    await this.listenForDrops();
    await this.listenToRust();
    await this.refresh();
  }

  /** Liga os avisos do Rust e mostra o que ele já tem. O aviso que chegar antes da resposta
   * espera por ela: fala de uma mudança posterior ao que ela conta. */
  private async listenToRust(): Promise<void> {
    let ready = (): void => undefined;
    const restored = new Promise<void>((resolve) => {
      ready = resolve;
    });
    await onCloseRequested(() => void this.closer.run());
    await onDocumentsOpened((outcome) => void restored.then(() => this.receive(outcome)));
    await onSettingsChanged(receiveSettings);
    await onDocumentsOpening((names) => void restored.then(() => this.opening.update(names)));
    this.restore(await startSession());
    ready();
  }

  // ── Documentos ────────────────────────────────────────────────────────────

  /** As abas dos documentos que o Rust já tinha: os da linha de comando ou, numa recarga, os
   * de antes dela, na mesma ordem e com a mesma aba à frente. */
  private restore(session: Session): void {
    receiveSettings(session.settings);
    this.opening.update(session.opening);
    session.failed.forEach(reportFailure);
    for (const info of session.documents) this.countDelivery(info);
    for (const info of restoredOrder(session.documents, session.tabs)) {
      this.insert(info, this.views.length);
    }
    this.activateOr(session.tabs.active, this.views.at(-1));
    if (session.interrupted > 0) this.offerTabs(session.interrupted);
    if (session.updates) {
      this.updates = new Updates({
        install: () => this.closer.run(installUpdate),
      });
      void this.updates.checkQuietly();
    }
  }

  /**
   * As abas de uma sessão que não terminou bem. Uma delas pode ter derrubado o app, e por
   * isso quem as reabre é a pessoa.
   */
  private offerTabs(count: number): void {
    this.dismissOffer = toast(
      "warning",
      "O Violeta não fechou direito da última vez.",
      {
        label: count === 1 ? "Reabrir a aba" : `Reabrir as ${count} abas`,
        run: () => void this.reopenTabs(),
      },
      { refused: () => void restoreTabs(false).catch(() => undefined) },
    );
  }

  private async reopenTabs(): Promise<void> {
    try {
      const { documents, active } = await restoreTabs(true);
      for (const info of documents) {
        this.countDelivery(info);
        if (!this.views.some((view) => view.info.id === info.id)) {
          this.insert(info, this.views.length);
        }
      }
      this.activateOr(active, this.active ?? this.views.at(-1));
    } catch (error) {
      toast("error", toFailure(error).message);
    }
  }

  /** Põe à frente a aba do documento `id` ou, sem ela, `other`. */
  private activateOr(id: number | null, other: DocumentView | undefined): void {
    const front = this.views.find((view) => view.info.id === id) ?? other;
    if (front) this.activate(front);
  }

  private receive(outcome: OpenOutcome): void {
    outcome.failed.forEach(reportFailure);
    for (const info of outcome.opened) this.add(info, !outcome.background);
  }

  /** A aba do documento: a que já existe, se ele já está aberto, ou uma nova. */
  private add(info: DocumentInfo, activate: boolean): void {
    this.countDelivery(info);
    const open = this.views.find((view) => view.info.id === info.id);
    const tabs = this.views.map((view) => view.info);
    const view = open ?? this.insert(info, insertionIndex(info, tabs));
    if (activate || !this.active) this.activate(view);
    else void this.refresh();
    if (!open && activate) void this.tellResumed(view);
  }

  /** O documento que não abre na primeira página diz por quê, e como ir a ela. */
  private async tellResumed(view: DocumentView): Promise<void> {
    await view.load();
    const page = Math.min(view.info.view?.page ?? 1, view.state.pages);
    if (page <= 1 || !view.state.loaded || !this.views.includes(view)) return;
    toast("info", `Continuando da página ${page}.`, {
      label: "Ir para o início",
      run: () => {
        if (!this.views.includes(view)) return;
        this.activate(view);
        view.goToPage(1);
      },
    });
  }

  private countDelivery({ id }: DocumentInfo): void {
    this.deliveries.set(id, (this.deliveries.get(id) ?? 0) + 1);
  }

  private insert(info: DocumentInfo, index: number): DocumentView {
    const view = new DocumentView(info, {
      openDocument: (opened) => this.add(opened, true),
      changed: (changed) => this.changed(changed),
      close: (closing) => void this.close(closing),
      activate: (chosen) => this.activate(chosen),
    });
    this.views.splice(index, 0, view);
    this.screen.adopt(view);
    this.stage.append(view.root);
    // A aba que voltou da última vez espera ser escolhida para ir ao disco.
    if (info.size !== null) void view.load();
    return view;
  }

  private activate(view: DocumentView | null): void {
    this.active = view;
    for (const v of this.views) v.setShown(v === view);
    this.toolbar.bind(view);
    this.screen.activated(view);
    void view?.load();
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
    // O Rust fica sabendo já, antes de a aba terminar de se desfazer: o mesmo arquivo pedido
    // de novo tem de abrir, e não voltar para o documento que está saindo. Se ele já respondeu
    // com este, a conta das entregas, que é a deste instante, não fecha, e o documento fica
    // para a aba que vem. A falha de liberar os bytes só pesa na memória.
    const { id } = view.info;
    const seen = this.deliveries.get(id) ?? 0;
    const released = view
      .rememberReading()
      .then(() => closeDocument(id, seen))
      .catch(() => undefined);
    await view.destroy();
    await released;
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

  // Uma busca em documento longo avisa de um resultado por página.
  private readonly renderToolbar = oncePerFrame(() => this.toolbar.render());

  private changed(view: DocumentView): void {
    if (view === this.active) {
      this.renderToolbar();
      this.renderTitle();
      this.screen.changed(view);
    }
    this.tabs.update(view);
  }

  // ── Comandos ──────────────────────────────────────────────────────────────

  private async pick(): Promise<void> {
    try {
      await pickDocuments();
    } catch (error) {
      toast("error", toFailure(error).message);
    }
  }

  private async openRecent(entry: RecentEntry): Promise<void> {
    try {
      this.add(await openRecent(entry.id), true);
    } catch (error) {
      const failure = toFailure(error);
      const gone = failure.code === "file_not_found" || failure.code === "location_unavailable";
      this.dismissRecentFailure = toast(
        "error",
        `${entry.name}: ${failure.message}`,
        gone ? { label: "Tirar da lista", run: () => void this.removeRecent(entry) } : undefined,
      );
      await this.refreshRecent();
    }
  }

  private async removeRecent(entry: RecentEntry): Promise<void> {
    this.dismissRecentFailure?.();
    const rows = [...this.welcome.querySelectorAll<HTMLElement>(".recent-row")];
    const position = rows.findIndex((row) => row.dataset.recent === String(entry.id));
    try {
      const accepted = await confirmForgetting({
        recentId: entry.id,
        title: "Tirar da lista?",
        action: "Tirar da lista",
        subtitle: entry.name,
      });
      if (!accepted) return;
      await removeRecent(entry.id);
    } catch (error) {
      toast("error", toFailure(error).message);
    }
    await this.refreshRecent();
    this.focusRecent(position);
  }

  /** O botão acionado saiu com o item: o foco passa para o vizinho, e não para o nada. */
  private focusRecent(position: number): void {
    const buttons = [...this.welcome.querySelectorAll<HTMLElement>(".recent-remove")];
    const next = buttons[Math.min(Math.max(position, 0), buttons.length - 1)];
    (next ?? this.welcome.querySelector<HTMLElement>(".btn-primary"))?.focus();
  }

  private async clearRecent(): Promise<void> {
    try {
      if (!(await confirmForgetting({ title: "Limpar os recentes?", action: "Limpar" }))) return;
      await clearRecent();
    } catch (error) {
      toast("error", toFailure(error).message);
    }
    this.historyErased();
  }

  /** Junta PDFs, a começar pelo que está na tela, se houver. */
  private async joinFiles(): Promise<void> {
    showJoin((await this.active?.openPdf()) ?? null);
  }

  /** O que o Rust lembrava se foi, e com ele o que a tela ainda oferecia. */
  private historyErased(): void {
    this.dismissOffer?.();
    for (const view of this.views) void view.historyChanged();
    void this.refreshRecent();
  }

  private async showInFolder(view = this.active): Promise<void> {
    if (!view) return;
    try {
      await showInFolder(view.info.id);
    } catch (error) {
      toast("error", toFailure(error).message);
    }
  }

  /** O menu do app, que existe também sem documento aberto. */
  private showAppMenu(anchor: HTMLElement): void {
    showMenu(anchor, [
      commandEntry("joinFiles", { icon: "merge", run: () => this.actions.joinFiles() }),
      { separator: true },
      commandEntry("settings", { icon: "settings", run: () => this.showSettings() }),
      commandEntry("shortcuts", { icon: "keyboard", run: showShortcuts }),
      { separator: true },
      { label: "Sobre o Violeta PDF", icon: "info", run: () => void showAbout() },
    ]);
  }

  private showSettings(): void {
    showSettings(() => this.historyErased(), this.updates);
  }

  // ── Renderização ──────────────────────────────────────────────────────────

  private async refresh(): Promise<void> {
    const empty = this.views.length === 0;
    this.welcome.hidden = !empty;
    this.toolbar.root.hidden = empty;
    this.tabs.sync(this.views, this.active);
    this.renderTitle();
    rememberTabs({
      order: this.views.map((view) => view.info.id),
      active: this.active?.info.id ?? null,
    });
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
      recentSection(recent, {
        open: (entry) => void this.openRecent(entry),
        remove: (entry) => void this.removeRecent(entry),
        clear: () => void this.clearRecent(),
      }),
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
    joinFiles: () => this.actions.joinFiles(),
    nextTab: () => this.cycle(1),
    previousTab: () => this.cycle(-1),
    nextArea: () => focusNextArea(this.mount, 1),
    previousArea: () => focusNextArea(this.mount, -1),
    fullscreen: () => this.screen.toggle(),
    settings: () => this.showSettings(),
    shortcuts: showShortcuts,
  };

  /** O que cada comando faz no documento ativo. */
  private readonly documentCommands: Record<CommandsOf<"document">, (view: DocumentView) => void> =
    {
      save: () => void this.actions.save(),
      saveCopy: () => this.actions.saveCopy(),
      print: () => this.actions.print(),
      extractPages: () => this.actions.extractPages(),
      properties: (view) => void view.properties(),
      closeTab: (view) => void this.close(view),
      goToPage: () => this.toolbar.focusPage(),
      back: (view) => view.goBack(),
      forward: (view) => view.goForward(),
      bookmark: (view) => view.toggleBookmark(),
      annotate: (view) => view.toggleAnnotations({ byKeyboard: true }),
      highlight: (view) => view.highlight(),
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
      sidebar: (view) => view.setSidebar(!view.state.sidebarShown),
      attachments: (view) => view.setDrawer(!view.state.drawerOpen),
      copyRegion: (view) => void view.copyRegion(),
      exportText: (view) => void view.exportText(),
      presentation: () => this.actions.present(),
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
    selectTool: (view) => void view.usePointer("select"),
    handTool: (view) => void view.usePointer("hand"),
    zoomArea: (view) => void view.zoomToArea(),
    undo: (view) => view.annotator.undo(),
    redo: (view) => view.annotator.redo(),
  };

  private onKey(event: KeyboardEvent): void {
    const combo = comboOf(event);
    if (event.key === "Tab" || event.key === "F6") markNavigation("keyboard");
    if (this.screen.takesKey(event, combo)) return;
    const id = commandOf(combo);
    if (id === undefined) {
      const undone = combo === "escape" && this.escape(event);
      if (undone || BLOCKED_KEYS.has(combo)) event.preventDefault();
    } else if (isCommandOf(id, "reading")) {
      if (!this.isTaken(event, combo) && this.read(id)) event.preventDefault();
    } else {
      // Mesmo quando não há o que fazer, a tecla não chega ao navegador: ele imprimiria,
      // buscaria ou ampliaria a interface do app no lugar do documento.
      event.preventDefault();
      if (!hasLayer()) this.run(id);
    }
  }

  /** Quem já tratou a tecla — uma lista, um menu, uma caixa do pdf.js — fica com ela. */
  private isTaken(event: KeyboardEvent, combo: string): boolean {
    return (
      event.defaultPrevented ||
      hasLayer() ||
      focusOwnsKey(event.target, combo) ||
      this.active?.annotator.ownsKey(event) === true
    );
  }

  /**
   * O Esc desfaz uma coisa por vez, da que está por cima à de baixo; o menu, o diálogo, a barra
   * de anotação e o campo em que se digita cuidam do seu. Devolve se havia o que desfazer.
   */
  private escape(event: KeyboardEvent): boolean {
    const { active: view, screen } = this;
    if (event.defaultPrevented || hasLayer() || isTypingTarget(event.target)) return false;
    if (view?.state.annotating) return false;
    if (view?.dropTool()) return true;
    if (view && (event.target as Element).closest?.(".topbar, .toolbar")) {
      view.focus();
      return true;
    }
    if (!screen.active) return false;
    if (!this.toolbar.dropSearch()) screen.leave();
    return true;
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

  /** Os botões laterais do mouse, que no navegador voltam e avançam. */
  private onMouseUp(event: MouseEvent): void {
    if (event.button !== 3 && event.button !== 4) return;
    event.preventDefault();
    if (!hasLayer()) this.run(event.button === 3 ? "back" : "forward");
  }

  /** O clique que leva a um ponto do documento deixa o teclado nele, para seguir lendo. */
  private returnToDocument(event: MouseEvent): void {
    if (event.detail === 0) return;
    const target = event.target as Element;
    const goes = target.closest(".thumb, .outline-item, .find-result, .bookmark-go, .comment-row");
    if (goes && !target.closest(".outline-toggle")) {
      this.active?.focus();
    }
  }

  private cycle(delta: number): void {
    if (this.views.length === 0) return;
    const index = this.active ? this.views.indexOf(this.active) : 0;
    this.activate(this.views[cycleIndex(index, this.views.length, delta)] ?? null);
  }
}

function reportFailure(failure: OpenFailure): void {
  toast("error", `${failure.name}: ${toFailure(failure.error).message}`);
}

function scroll(view: DocumentView, gesture: ScrollGesture): boolean {
  const { HORIZONTAL, PAGE } = viewerLib.ScrollMode;
  return scrollDocument(view, gesture, { horizontal: HORIZONTAL, page: PAGE });
}

function markNavigation(by: "keyboard" | "pointer"): void {
  document.documentElement.dataset.navigation = by;
}
