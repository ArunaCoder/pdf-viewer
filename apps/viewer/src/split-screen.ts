// A tela dividida: dois documentos lado a lado, para comparar. Um deles está em uso, e é o da
// barra, dos atalhos e da janela: o último em que a pessoa clicou ou pôs o foco. Quem são os dois é
// de `panes.ts`; como rolam juntos, de `linked-scroll.ts`; o que há em volta deles, de
// `split-frame.ts`.

import type { DocumentView } from "./document-view";
import { el } from "./dom";
import { LinkedScroll, type ScrollPane } from "./linked-scroll";
import { Panes } from "./panes";
import { SplitFrame } from "./split-frame";
import { tabNames } from "./tab-menus";
import { commandEntry, type MenuEntry, showMenu, toast } from "./ui";

/** Quanto a lista de documentos fica abaixo do alto da tela, em pixels. */
const MENU_DROP = 16;

export interface SplitHost {
  views(): readonly DocumentView[];
  /** As abas, da vista por último à vista há mais tempo. */
  recent(): readonly DocumentView[];
  /** Passa o uso à aba; sem `focus`, o teclado continua onde está. */
  activate(view: DocumentView, focus?: boolean): void;
  /** Mudou quem está na tela. */
  changed(): void;
  /** Só um documento tem lugar na tela: ela está cheia. */
  alone(): boolean;
  leaveFullScreen(): void;
}

export class SplitScreen {
  /** O que o leitor de tela diz do que mudou. */
  readonly spoken = el("div", { class: "visually-hidden", attrs: { role: "status" } });
  private readonly panes = new Panes<DocumentView>();
  private readonly link = new LinkedScroll<ScrollPane>();
  private readonly frame: SplitFrame;

  constructor(
    private readonly stage: HTMLElement,
    private readonly host: SplitHost,
  ) {
    this.frame = new SplitFrame(stage, {
      scrollTogether: () => this.toggleLink(),
      unite: () => this.unite(),
      focus: () => this.active?.focus(),
    });
    // Antes de quem recebe o gesto: a página clicada já o trata como a do documento em uso.
    const early = { capture: true, passive: true };
    stage.addEventListener("pointerdown", ({ target }) => this.reach(target), early);
    stage.addEventListener("focusin", (event) => this.onFocus(event));
    window.addEventListener("pointerdown", () => this.lead(this.active), early);
    window.addEventListener("keydown", () => this.lead(this.active), early);
    // A roda rola o documento em que o ponteiro está, sem o pôr em uso.
    stage.addEventListener("wheel", ({ target }) => this.lead(this.viewAt(target)), early);
  }

  // ── Quem está na tela ─────────────────────────────────────────────────────

  /** O documento em uso. */
  get active(): DocumentView | null {
    return this.panes.active;
  }

  /** O outro, com a tela dividida. */
  get beside(): DocumentView | null {
    return this.panes.beside;
  }

  get shown(): readonly DocumentView[] {
    return this.panes.shown(this.host.alone());
  }

  includes(view: DocumentView): boolean {
    return this.panes.includes(view);
  }

  /** Passa o uso a `view`; de fora da divisão, ela toma o lugar da que estava em uso. */
  use(view: DocumentView | null): void {
    const passing = view !== null && view === this.beside;
    this.panes.use(view);
    this.lead(view);
    if (passing) this.say(`${this.nameOf(view)} em uso.`);
  }

  /** A aba `view` se fechou; `next` é a vizinha dela. */
  close(view: DocumentView, next: DocumentView | null): void {
    this.panes.close(view, next);
  }

  /** `next` é o mesmo documento que `old`, noutra aba. */
  replace(old: DocumentView, next: DocumentView): void {
    this.panes.replace(old, next);
    this.link.replace(old.scroll, next.scroll);
  }

  /** Põe cada documento no lugar dele. */
  render(): void {
    const { active, panes, shown } = this;
    const [left, right] = shown;
    this.link.keep(panes.shown().map(({ scroll }) => scroll));
    // A moldura primeiro: ela ainda precisa saber quem já aparecia.
    if (left && right && active) {
      const side = (view: DocumentView) => ({ view, name: this.nameOf(view) });
      this.frame.show([side(left), side(right)], active, this.link.on);
    } else {
      this.frame.hide();
    }
    for (const view of this.host.views()) {
      view.setDivided(panes.divided && panes.includes(view));
      view.setPlace(view === active ? "active" : shown.includes(view) ? "beside" : "hidden");
    }
  }

  // ── Dividir e desfazer ────────────────────────────────────────────────────

  /** O comando: divide a tela com outro documento, ou desfaz a divisão. */
  toggle(): void {
    if (this.panes.divided && !this.host.alone()) {
      this.unite();
      return;
    }
    if (this.beside) {
      // A divisão esperava a tela cheia acabar.
      this.host.leaveFullScreen();
      return;
    }
    const others = this.host.recent().filter((view) => view !== this.active);
    const [only] = others;
    if (!only) toast("info", "Abra outro documento para dividir a tela.");
    else if (others.length === 1) this.open(only);
    else this.choose(others);
  }

  /** Põe `view` ao lado do documento em uso. */
  open(view: DocumentView): void {
    if (!this.panes.divide(view) || !this.active) return;
    if (this.host.alone()) this.host.leaveFullScreen();
    this.host.changed();
    this.say(`Tela dividida: ${this.nameOf(view)} ao lado de ${this.nameOf(this.active)}.`);
  }

  unite(): void {
    this.panes.unite();
    this.host.changed();
    this.say("Divisão desfeita.");
  }

  /** Pergunta quem fica ao lado, numa lista que se percorre pelo teclado. */
  private choose(others: readonly DocumentView[]): void {
    const entries = others.map((view) => ({
      label: this.nameOf(view),
      title: view.info.path ?? `${view.info.name} (anexo)`,
      run: () => this.open(view),
    }));
    const { left, top, width } = this.stage.getBoundingClientRect();
    const focused =
      document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
    showMenu(focused, [{ heading: "Abrir ao lado" }, ...entries], {
      x: left + width / 2,
      y: top + MENU_DROP,
    });
  }

  /** As linhas dos menus que falam da divisão. */
  entries(): MenuEntry[] {
    const { divided } = this.panes;
    const split = commandEntry("split", {
      icon: "split",
      kind: "toggle",
      checked: divided,
      run: () => this.toggle(),
    });
    if (!divided) return [split];
    const together = commandEntry("scrollTogether", {
      icon: "scroll-together",
      kind: "toggle",
      checked: this.link.on,
      run: () => this.toggleLink(),
    });
    return [split, together];
  }

  // ── Rolar juntos ──────────────────────────────────────────────────────────

  toggleLink(): void {
    const [left, right] = this.panes.shown();
    if (!left || !right) {
      toast("info", "Divida a tela para rolar dois documentos juntos.");
      return;
    }
    if (this.link.on) {
      this.link.unlink();
      this.say("Cada documento rola por si.");
    } else if (this.link.link(left.scroll, right.scroll)) {
      this.lead(this.active);
      this.say("Os dois documentos rolam juntos.");
    } else {
      toast("info", "Para rolar juntos, os dois documentos precisam estar abertos na tela.");
    }
    this.render();
  }

  /** `view` rolou; com `settling`, por se acomodar à tela. */
  scrolled(view: DocumentView, settling: boolean): void {
    this.link.moved(view.scroll, settling);
  }

  appeared(view: DocumentView): void {
    this.link.appeared(view.scroll);
  }

  private lead(view: DocumentView | null): void {
    if (view) this.link.lead(view.scroll);
  }

  // ── O gesto que passa o uso ───────────────────────────────────────────────

  /** O documento do lado em que `target` está; `null` no que é dos dois. */
  private viewAt(target: EventTarget | null): DocumentView | null {
    if (!(target instanceof Element) || target.closest(".split-pair")) return null;
    const root = target.closest(".workspace");
    return this.shown.find((view) => view.root === root) ?? null;
  }

  private reach(target: EventTarget | null): void {
    const view = this.viewAt(target);
    if (view && view === this.beside) this.host.activate(view, false);
  }

  private onFocus({ target, relatedTarget }: FocusEvent): void {
    const from = target instanceof Element ? target : null;
    if (this.viewAt(from) !== this.beside || !this.beside) return;
    // Ao deixar um texto que se escrevia, o pdf.js puxa o foco para ele, com a pessoa já do outro
    // lado.
    if (from?.closest(".annotationEditorLayer")) {
      if (relatedTarget instanceof HTMLElement) relatedTarget.focus({ preventScroll: true });
      else this.active?.focus();
      return;
    }
    this.reach(from);
  }

  /** O nome do documento, com a pasta se outro aberto tem o mesmo: duas versões do mesmo arquivo
   * costumam ter. */
  private nameOf(view: DocumentView): string {
    const views = this.host.views();
    return tabNames(views)[views.indexOf(view)] ?? view.info.name;
  }

  private say(text: string): void {
    this.spoken.textContent = text;
  }
}
