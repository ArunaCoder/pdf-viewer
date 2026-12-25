// A casca do webview: abas, tela inicial, barra de ferramentas, atalhos e a chegada de
// documentos — pelo seletor, pelos recentes e pelo que o Rust entrega (linha de comando,
// arrastar e soltar, segunda instância).

import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { showAbout } from "./about-dialog";
import { mountAnnouncer } from "./announcer";
import { appearanceEntries } from "./appearance-menu";
import { BLOCKED_KEYS, type CommandId, type CommandsOf, commandOf, isCommandOf } from "./commands";
import { installContextMenu } from "./context-menu";
import { limitCopyTo } from "./copy";
import { DocumentView } from "./document-view";
import { el } from "./dom";
import { FileReload } from "./file-reload";
import { oncePerFrame } from "./frame";
import { FullScreen } from "./full-screen";
import { Home } from "./home";
import { icon } from "./icons";
import {
  closeDocument,
  type DocumentInfo,
  installUpdate,
  type LeftTab,
  type OpenOutcome,
  onCloseRequested,
  onDocumentsOpened,
  onDocumentsOpening,
  onSettingsChanged,
  pickDocuments,
  reopenClosedTab,
  restoreTabs,
  type Session,
  showInFolder,
  startSession,
  toFailure,
} from "./ipc";
import { showJoin } from "./join-dialog";
import { installLinkHint } from "./link-hint";
import { LoadedTabs } from "./loaded-tabs";
import { reportFailures } from "./open-failures";
import { OpeningNotice } from "./opening-notice";
import { viewerLib } from "./pdfjs";
import { focusOwnsKey, type ScrollGesture, scrollDocument } from "./reading-keys";
import { focusNextArea } from "./regions";
import { WindowCloser } from "./saving";
import { rememberTabs } from "./session-tabs";
import { receiveSettings } from "./settings";
import { showSettings } from "./settings-dialog";
import { comboOf } from "./shortcuts";
import { showShortcuts } from "./shortcuts-dialog";
import { SpaceHand } from "./space-hand";
import { SplitScreen } from "./split-screen";
import { type TabActions, type TabSet, tabEntries, tabListEntries } from "./tab-menus";
import { cycleIndex, indexAfterClose, insertionIndex, moveItem, restoredOrder } from "./tab-order";
import { TabStrip } from "./tab-strip";
import type { Term } from "./text-search";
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
  private readonly tabActions: TabActions = {
    activate: (view) => this.activate(view),
    close: (view) => void this.close(view),
    closeAll: (closing, keep) => void this.closeAll(closing, keep),
    move: (view, index) => this.move(view, index),
    reopen: () => this.reopenTab(),
    reload: (view) => void this.reloads.reload(view),
    showInFolder: (view) => void this.showInFolder(view),
    openBeside: (view) => this.split.open(view),
    splitEntries: () => this.split.entries(),
  };
  private readonly tabs = new TabStrip({
    ...this.tabActions,
    list: (anchor) => showMenu(anchor, tabListEntries(this.tabSet, this.tabActions)),
  });
  private readonly stage = el("main", { class: "stage" });
  private readonly split = new SplitScreen(this.stage, {
    views: () => this.views,
    recent: () => this.loaded.recent,
    activate: (view, focus) => this.activate(view, focus),
    changed: () => this.arranged(),
    alone: () => this.screen.active,
    leaveFullScreen: () => this.screen.leave(),
  });
  private readonly home = new Home({
    pick: () => void this.pick(),
    joinFiles: () => this.actions.joinFiles(),
    show: (info) => this.add(info, true),
    reopenTab: () => this.reopenTab(),
    erased: () => this.historyErased(),
    settled: () => this.closing,
  });
  private readonly loaded = new LoadedTabs<DocumentView>(() => this.views);
  private readonly reloads = new FileReload({
    shown: () => this.split.shown,
    includes: (view) => this.views.includes(view),
    prepare: (info) => {
      this.countDelivery(info);
      return this.views.find((view) => view.info.id === info.id) ?? this.create(info);
    },
    swap: (old, next) => this.swap(old, next),
    discard: (view) => {
      void this.release(view, null);
      void view.destroy();
    },
  });
  private readonly recentButton = button({
    icon: "clock",
    title: "Recentes",
    class: "tab-recent",
    attrs: { "aria-haspopup": "menu", "aria-expanded": "false" },
    onClick: (event) => this.home.showMenu(event.currentTarget as HTMLElement),
  });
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
    splitEntries: () => this.split.entries(),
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
  /** Até o Rust saber de todas as abas que já fecharam. */
  private closing = Promise.resolve();
  /** Até a última aba pedida de volta estar no lugar. */
  private reopening = Promise.resolve();
  private readonly toolbar: Toolbar;
  private readonly shell = el("div", { class: "shell" });
  private readonly screen = new FullScreen(this.shell, {
    views: () => this.views,
    active: () => this.active,
    turned: () => this.split.render(),
  });

  /** O espaço: o toque desce uma tela, e a tecla segurada arrasta a página. */
  private readonly space = new SpaceHand<DocumentView>((view) => {
    if (view === this.active) scroll(view, "pageDown", { released: true });
  });

  constructor(private readonly mount: HTMLElement) {
    this.toolbar = new Toolbar(this.actions);
  }

  /** O documento em uso. */
  private get active(): DocumentView | null {
    return this.split.active;
  }

  private get tabSet(): TabSet {
    return { views: this.views, active: this.split.active, beside: this.split.beside };
  }

  async start(): Promise<void> {
    this.shell.append(
      el("header", { class: "topbar" }, [
        el("div", { class: "brand" }, [
          el("span", { class: "brand-mark" }, [icon("paperclip", 15)]),
          el("span", { class: "brand-name", text: "Violeta" }),
        ]),
        this.tabs.root,
        this.tabs.listButton,
        button({
          icon: "plus",
          command: "open",
          title: "Abrir PDF em nova aba",
          class: "tab-new",
          onClick: () => void this.pick(),
        }),
        this.recentButton,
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
    this.stage.append(this.home.root);
    mountToasts();
    mountAnnouncer();
    installLinkHint();
    setFocusHome(() => (this.active ?? this.home).focus());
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
    this.reloads.start();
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
    reportFailures(session.failed);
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
    reportFailures(outcome.failed);
    for (const info of outcome.opened) this.add(info, !outcome.background);
  }

  /** A aba do documento: a que já existe, se ele já está aberto, ou uma nova. A que volta de
   * ser fechada tem o lugar dela, `place`; a que vem de uma busca nos anexos, o termo dela. */
  private add(
    info: DocumentInfo,
    activate: boolean,
    { place, found = null }: { place?: number; found?: Term | null } = {},
  ): void {
    this.countDelivery(info);
    const open = this.views.find((view) => view.info.id === info.id);
    const older = open ? undefined : this.olderVersionOf(info);
    if (older) {
      if (activate) this.activate(older);
      void this.reloads.put(older, info);
      return;
    }
    const tabs = this.views.map((view) => view.info);
    const view = open ?? this.insert(info, place ?? insertionIndex(info, tabs));
    // Antes de a aba vir à frente, que é quando a barra lê dela o termo.
    if (found) view.findFromStart(found);
    if (activate || !this.active) this.activate(view);
    else void this.refresh();
    if (!open && activate && place === undefined && !found) void this.tellResumed(view);
  }

  /** A aba do mesmo arquivo de antes de ele mudar, se nela não há nada por salvar: o arquivo
   * aberto de novo toma o lugar dela, em vez de ficar ao lado. */
  private olderVersionOf({ path }: DocumentInfo): DocumentView | undefined {
    if (path === null) return undefined;
    return this.views.find(
      ({ info, saver, state }) =>
        info.path?.toLowerCase() === path.toLowerCase() &&
        !saver.canSave &&
        !saver.saving &&
        !state.annotating,
    );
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
    const view = this.create(info);
    this.views.splice(index, 0, view);
    // A aba que voltou da última vez espera ser escolhida para ir ao disco.
    if (info.size !== null && this.loaded.hasRoom) void view.load();
    return view;
  }

  /** A aba do documento `info`, escondida e ainda fora da faixa. */
  private create(info: DocumentInfo): DocumentView {
    const view = new DocumentView(info, {
      openDocument: (opened, found, front) => this.add(opened, front, { found }),
      changed: (changed) => this.changed(changed),
      close: (closing) => void this.close(closing),
      activate: (chosen) => this.activate(chosen),
      reload: (changed) => void this.reloads.reload(changed),
      scrolled: (scrolled, settling) => this.split.scrolled(scrolled, settling),
      appeared: (shown) => this.split.appeared(shown),
    });
    this.screen.adopt(view);
    this.stage.append(view.root);
    return view;
  }

  /** Põe a aba em uso, na tela. Sem `focus`, o teclado continua onde está. */
  private activate(view: DocumentView | null, focus = true): void {
    this.split.use(view);
    this.split.render();
    this.toolbar.bind(view);
    this.screen.activated(view);
    if (focus) view?.focus();
    void this.refresh();
    void this.loadShown();
  }

  /** Mudou quem está na tela, e não quem está em uso. */
  private arranged(): void {
    this.split.render();
    void this.refresh();
    void this.loadShown();
  }

  private async loadShown(): Promise<void> {
    const { active, beside } = this.split;
    // A em uso por último: é ela a mais recente.
    const shown = [beside, active].filter((view) => view !== null);
    for (const view of shown) this.loaded.show(view);
    await Promise.all(shown.map((view) => view.load()));
    this.restOthers();
    void this.reloads.check();
  }

  /** As abas que há muito não se veem soltam o documento; escolhidas, elas o carregam de novo
   * no mesmo ponto. */
  private restOthers(): void {
    // No meio de um diálogo, de um menu ou de um arrasto, alguém pode estar com a aba na mão.
    if (hasLayer() || this.tabs.held) return;
    const idle = this.loaded
      .surplus()
      .filter((view) => view.canRest && !this.reloads.concerns(view));
    if (idle.length === 0) return;
    for (const old of idle) {
      const next = this.create({ ...old.info, view: old.currentReading() ?? old.info.view });
      next.inherit(old);
      this.views.splice(this.views.indexOf(old), 1, next);
      void old.rememberReading();
      void old.destroy();
    }
    void this.refresh();
  }

  /** Põe `next` no lugar da aba `old`: é o mesmo arquivo, como ele está agora. */
  private swap(old: DocumentView, next: DocumentView): void {
    const index = this.views.indexOf(old);
    const arrived = !this.views.includes(next);
    this.views.splice(index, 1, ...(arrived ? [next] : []));
    // A tela pode ter mudado enquanto ela se abria fora da faixa.
    this.screen.adopt(next);
    const focused = document.activeElement;
    const inside = old.root.contains(focused) || focused === document.body;
    void this.release(old, null);
    this.split.replace(old, next);
    if (this.active === next) this.activate(next, inside);
    else this.arranged();
    void old.destroy();
  }

  /** O Rust fica sabendo já que a aba se foi, antes de ela terminar de se desfazer: o mesmo
   * arquivo pedido de novo tem de abrir, e não voltar para o documento que está saindo. Se ele
   * já respondeu com este, a conta das entregas, que é a deste instante, não fecha, e o
   * documento fica para a aba que vem. A falha de liberar os bytes só pesa na memória. */
  private release(view: DocumentView, tab: LeftTab | null): Promise<void> {
    const { id } = view.info;
    const seen = this.deliveries.get(id) ?? 0;
    // Uma depois da outra: é a ordem em que elas se reabrem.
    this.closing = Promise.all([view.rememberReading(), this.closing])
      .then(() => closeDocument(id, seen, tab))
      .catch(() => undefined);
    return this.closing;
  }

  /** Fecha a aba; `false` se a pessoa preferiu mantê-la, com o que há nela por salvar. */
  private async close(view: DocumentView): Promise<boolean> {
    if (!this.views.includes(view)) return true;
    // De fora da tela dividida, a aba ocupa um lado dela só enquanto se pergunta.
    const guest = this.split.beside !== null && !this.split.includes(view);
    const { active: displaced } = this;
    // A pergunta é sobre o que está na tela.
    if (view.state.modified && view !== this.active) this.activate(view);
    if (!(await view.saver.confirmClose())) return false;
    const index = this.views.indexOf(view);
    if (index < 0) return true;
    if (guest && displaced && this.active === view) this.activate(displaced);
    this.views.splice(index, 1);
    const released = this.release(view, { place: index, view: view.currentReading() });
    const next = indexAfterClose(index, this.views.length + 1);
    const inUse = this.active === view;
    this.split.close(view, next === null ? null : (this.views[next] ?? null));
    if (inUse) this.activate(this.active);
    else this.arranged();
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
    const view = this.views.find((open) => open.info.id === id);
    if (!view) return [];
    return tabEntries(view, this.tabSet, this.tabActions);
  }

  /** Leva a aba à posição `index`, ou à ponta mais perto dela. */
  private move(view: DocumentView, index: number): void {
    const from = this.views.indexOf(view);
    if (from < 0) return;
    moveItem(this.views, from, index);
    void this.refresh();
    this.tabs.reveal(view);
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

  /** Reabre a última aba fechada, no lugar dela. Um pedido de cada vez: apertar a tecla três
   * vezes traz as três na ordem em que estavam. */
  private reopenTab(): void {
    const reopen = async (): Promise<void> => {
      await this.closing;
      try {
        const tab = await reopenClosedTab();
        if (tab.state === "opened") this.add(tab.document, true, { place: tab.place });
        else if (tab.state === "failed") reportFailures([tab]);
        else toast("info", "Não há aba fechada para reabrir.");
      } catch (error) {
        toast("error", toFailure(error).message);
      }
    };
    this.reopening = this.reopening.then(reopen);
  }

  /** Junta PDFs, a começar pelo que está na tela, se houver. */
  private async joinFiles(): Promise<void> {
    showJoin((await this.active?.openPdf()) ?? null);
  }

  /** O que o Rust lembrava se foi, e com ele o que a tela ainda oferecia. */
  private historyErased(): void {
    this.dismissOffer?.();
    for (const view of this.views) void view.historyChanged();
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
    showSettings(() => this.home.erased(), this.updates);
  }

  // ── Renderização ──────────────────────────────────────────────────────────

  private async refresh(): Promise<void> {
    const empty = this.views.length === 0;
    this.toolbar.root.hidden = empty;
    // Sem documento, os recentes estão na tela.
    this.recentButton.hidden = empty;
    this.tabs.sync(this.views, this.active, this.split.beside);
    this.renderTitle();
    rememberTabs({
      order: this.views.map((view) => view.info.id),
      active: this.active?.info.id ?? null,
    });
    await this.home.setShown(empty);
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

  // ── Entrada ───────────────────────────────────────────────────────────────

  /** O overlay de soltar; o arquivo em si é aberto pelo Rust, que recebe o evento. */
  private async listenForDrops(): Promise<void> {
    await getCurrentWebview().onDragDropEvent((event) => {
      const type = event.payload.type;
      this.dropOverlay.classList.toggle("visible", type === "enter" || type === "over");
    });
  }

  /** O que cada comando que dispensa documento faz. */
  private readonly appCommands: Record<CommandsOf<"app">, (combo: string) => void> = {
    open: () => this.actions.open(),
    joinFiles: () => this.actions.joinFiles(),
    nextTab: () => this.cycle(1),
    previousTab: () => this.cycle(-1),
    goToTab: (combo) => this.goToTab(Number(combo.at(-1)) - 1),
    lastTab: () => this.goToTab(this.views.length - 1),
    reopenTab: () => this.reopenTab(),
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
      reload: (view) => void this.reloads.reload(view),
      extractPages: () => this.actions.extractPages(),
      properties: (view) => void view.properties(),
      closeTab: (view) => void this.close(view),
      moveTabLeft: (view) => this.move(view, this.views.indexOf(view) - 1),
      moveTabRight: (view) => this.move(view, this.views.indexOf(view) + 1),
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
      nightMode: (view) => view.setNightMode(!view.state.nightMode),
      split: () => this.split.toggle(),
      scrollTogether: () => this.split.toggleLink(),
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
    const id = commandAt(event.target, combo);
    if (id === undefined) {
      const undone = combo === "escape" && this.escape(event);
      if (undone || BLOCKED_KEYS.has(combo)) event.preventDefault();
    } else if (isCommandOf(id, "reading")) {
      if (!this.isTaken(event, combo) && this.read(id, combo)) event.preventDefault();
    } else {
      // Mesmo quando não há o que fazer, a tecla não chega ao navegador: ele imprimiria,
      // buscaria ou ampliaria a interface do app no lugar do documento.
      event.preventDefault();
      if (!hasLayer()) this.run(id, combo);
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

  /** `combo` é a tecla que o acionou: a das abas por número diz qual delas. */
  private run(id: CommandsOf<"app" | "document">, combo = ""): void {
    if (isCommandOf(id, "app")) this.appCommands[id](combo);
    else if (this.active) this.documentCommands[id](this.active);
  }

  /** Executa o comando de leitura; `false` quando a tecla fica para o navegador. */
  private read(id: CommandsOf<"reading">, combo: string): boolean {
    // Sem documento lido, o Ctrl+A do navegador selecionaria os textos da interface.
    if (!this.active?.state.loaded) return id === "selectAll";
    if (combo === "space") {
      this.space.press(this.active);
      return true;
    }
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
    // Com Ctrl ou Shift o clique seleciona páginas, e o teclado fica na lista delas.
    if (event.detail === 0 || event.ctrlKey || event.shiftKey) return;
    const target = event.target as Element;
    const goes = target.closest(".thumb, .outline-item, .find-result, .bookmark-go, .comment-row");
    if (goes && !target.closest(".outline-toggle")) {
      this.active?.focus();
    }
  }

  private cycle(delta: number): void {
    if (this.views.length === 0) return;
    const index = this.active ? this.views.indexOf(this.active) : 0;
    this.goToTab(cycleIndex(index, this.views.length, delta));
  }

  /** Mostra a aba da posição `index`, se houver uma lá. */
  private goToTab(index: number): void {
    const view = this.views[index];
    if (view && view !== this.active) this.activate(view);
  }
}

/** O comando da tecla; num campo, a letra e o sinal são texto. */
function commandAt(target: EventTarget | null, combo: string): CommandId | undefined {
  return combo.length === 1 && isTypingTarget(target) ? undefined : commandOf(combo);
}

function scroll(
  view: DocumentView,
  gesture: ScrollGesture,
  options: { released?: boolean } = {},
): boolean {
  const { HORIZONTAL, PAGE } = viewerLib.ScrollMode;
  return scrollDocument(view, gesture, { horizontal: HORIZONTAL, page: PAGE }, options);
}

function markNavigation(by: "keyboard" | "pointer"): void {
  document.documentElement.dataset.navigation = by;
}
