// A faixa de abas. Cada documento tem uma aba só, do começo ao fim: o que muda nela é
// atualizado no lugar, porque o documento avisa de cada página e de cada resultado da busca, e
// refazer as abas a cada aviso trava a janela, tira o foco e perde o clique em andamento.

import { commandOf, shortcutText } from "./commands";
import { splitName } from "./document-names";
import type { DocumentView } from "./document-view";
import { el } from "./dom";
import { icon } from "./icons";
import { comboOf } from "./shortcuts";
import { TabDrag } from "./tab-drag";
import { TabScroller } from "./tab-scroller";
import { button } from "./ui";

export interface TabStripHost {
  activate(view: DocumentView): void;
  close(view: DocumentView): void;
  /** Leva a aba à posição `index`. */
  move(view: DocumentView, index: number): void;
  /** Mostra a lista de todas as abas, a partir do botão. */
  list(anchor: HTMLElement): void;
}

const UNSAVED = "Alterações não salvas";

interface Tab {
  readonly root: HTMLElement;
  /** O ponto do documento com alterações por salvar. */
  readonly unsaved: HTMLElement;
  readonly attachments: HTMLElement;
  /** O sinal de que ela é uma das duas da tela dividida. */
  readonly divided: HTMLElement;
  /** O que a aba mostra agora: o aviso que não muda nada nela não toca a tela. */
  shown: string;
}

export class TabStrip {
  readonly root = el("div", {
    class: "tabs",
    attrs: { role: "tablist", "aria-label": "Documentos" },
  });
  private readonly tabs = new Map<DocumentView, Tab>();
  private active: DocumentView | null = null;
  private beside: DocumentView | null = null;
  private readonly scroller: TabScroller;
  private readonly drag: TabDrag;

  constructor(private readonly host: TabStripHost) {
    this.scroller = new TabScroller(
      this.root,
      () => this.elementOf(this.active),
      (anchor) => host.list(anchor),
    );
    this.drag = new TabDrag(this.root, (element, index) => {
      const view = this.viewOf(element);
      if (view) host.move(view, index);
    });
  }

  /** O botão que lista todas as abas, à vista quando a faixa não as mostra todas. */
  get listButton(): HTMLElement {
    return this.scroller.listButton;
  }

  /** Uma aba está sob o botão do mouse: trocá-la agora perderia o clique ou o arrasto. */
  get held(): boolean {
    return this.drag.held;
  }

  /** Deixa uma aba por documento, na ordem de `views`, com a de `active` em destaque e, com a tela
   * dividida, a de `beside` marcada também. */
  sync(
    views: readonly DocumentView[],
    active: DocumentView | null,
    beside: DocumentView | null,
  ): void {
    const arrived = views.some((view) => !this.tabs.has(view));
    // O arrasto fala das abas que estavam ali quando ele começou.
    if (arrived || views.length !== this.tabs.size) this.drag.cancel();
    const focused = this.focusedTab();
    const focusedAt = focused ? [...this.root.children].indexOf(focused) : -1;
    for (const [view, tab] of this.tabs) {
      if (views.includes(view)) continue;
      tab.root.remove();
      this.tabs.delete(view);
    }
    views.forEach((view, index) => {
      const { root } = this.tabOf(view);
      const place = this.root.children.item(index);
      if (place !== root) this.root.insertBefore(root, place);
      root.classList.toggle("active", view === active);
      root.classList.toggle("beside", view === beside);
      root.setAttribute("aria-selected", String(view === active));
      root.tabIndex = view === active ? 0 : -1;
    });
    const activated = active !== this.active;
    this.active = active;
    this.beside = beside;
    for (const view of views) this.update(view);
    this.scroller.measure();
    // Fechar outra aba não puxa a faixa de volta: quem fecha várias seguidas a rolou até elas.
    if (activated || arrived) this.reveal(active);
    if (focused && !focused.contains(document.activeElement)) {
      // A aba com o foco mudou de lugar, ou saiu: ele fica nela, ou na que tomou o lugar dela.
      const { children } = this.root;
      const heir = children.item(Math.min(focusedAt, children.length - 1));
      (focused.isConnected ? focused : (heir as HTMLElement | null))?.focus();
    }
  }

  private focusedTab(): HTMLElement | undefined {
    const { activeElement } = document;
    return [...this.tabs.values()].find(({ root }) => root.contains(activeElement))?.root;
  }

  /** Rola a faixa até a aba do documento. */
  reveal(view: DocumentView | null): void {
    this.scroller.reveal(this.elementOf(view));
  }

  /** Atualiza o que a aba mostra do documento. */
  update(view: DocumentView): void {
    const tab = this.tabs.get(view);
    if (!tab) return;
    const { modified, attachmentCount } = view.state;
    const count = attachmentCount ?? 0;
    const beside = view === this.beside;
    const divided = beside || (this.beside !== null && view === this.active);
    const shown = `${modified} ${view.saver.saving} ${count} ${divided} ${beside}`;
    if (tab.shown === shown) return;
    tab.shown = shown;
    tab.divided.hidden = !divided;
    tab.unsaved.hidden = !modified;
    tab.unsaved.classList.toggle("saving", view.saver.saving);
    tab.attachments.hidden = count === 0;
    tab.attachments.title = `${count} anexo(s)`;
    // O nome próprio esconde do leitor de tela o que há dentro da aba, o ponto inclusive.
    const notes = [...(beside ? ["ao lado"] : []), ...(modified ? [UNSAVED.toLowerCase()] : [])];
    tab.root.setAttribute("aria-label", [view.info.name, ...notes].join(", "));
    this.scroller.measure();
  }

  private elementOf(view: DocumentView | null): HTMLElement | undefined {
    return view ? this.tabs.get(view)?.root : undefined;
  }

  private viewOf(element: Element | null): DocumentView | undefined {
    return [...this.tabs].find(([, tab]) => tab.root === element)?.[0];
  }

  private tabOf(view: DocumentView): Tab {
    const existing = this.tabs.get(view);
    if (existing) return existing;
    const tab = this.build(view);
    this.tabs.set(view, tab);
    this.update(view);
    return tab;
  }

  private build(view: DocumentView): Tab {
    const unsaved = el("span", {
      class: "tab-unsaved",
      title: UNSAVED,
      attrs: { role: "img", "aria-label": UNSAVED },
    });
    unsaved.hidden = true;
    const attachments = el("span", { class: "tab-dot" });
    attachments.hidden = true;
    const divided = el("span", { class: "tab-split", title: "Na tela dividida" }, [
      icon("split", 14),
    ]);
    divided.hidden = true;
    const closeButton = button({
      icon: "x",
      title: `Fechar (${shortcutText("closeTab")})`,
      size: "sm",
      class: "tab-close",
      // Fora da ordem do Tab: a aba em foco já fecha com Delete.
      attrs: { tabindex: "-1" },
      onClick: (event) => {
        event.stopPropagation();
        this.host.close(view);
      },
    });
    const root = el(
      "div",
      {
        class: "tab",
        title: view.info.path ?? `${view.info.name} (anexo)`,
        dataset: { doc: String(view.info.id) },
        // O nome, posto em `update`, é próprio: senão o leitor de tela lhe juntaria o do
        // botão de fechar.
        attrs: { role: "tab" },
        on: {
          click: () => this.host.activate(view),
          // Na faixa que rola, o Windows faria do botão do meio a rolagem com o mouse solto, e
          // a aba não fecharia.
          mousedown: (event) => {
            if (event.button === 1) event.preventDefault();
          },
          auxclick: (event) => {
            if (event.button === 1) this.host.close(view);
          },
          keydown: (event) => {
            if (event.target === event.currentTarget) this.onKey(event, view);
          },
        },
      },
      [
        el("span", { class: "tab-icon" }, [
          icon(view.info.parentId === null ? "file-pdf" : "paperclip", 15),
        ]),
        unsaved,
        nameLabel(view.info.name),
        attachments,
        divided,
        closeButton,
      ],
    );
    return { root, unsaved, attachments, divided, shown: "" };
  }

  /** As setas andam pelas abas sem trocar de documento; Enter ou espaço troca. */
  private onKey(event: KeyboardEvent, view: DocumentView): void {
    const own = event.currentTarget as HTMLElement;
    const place = [...this.root.children].indexOf(own);
    const last = this.root.childElementCount - 1;
    const focusAt = (index: number): void =>
      (this.root.children.item(index) as HTMLElement | null)?.focus();
    const commands: Record<string, () => void> = {
      enter: () => this.host.activate(view),
      space: () => this.host.activate(view),
      delete: () => this.host.close(view),
      arrowleft: () => focusAt(place - 1),
      arrowright: () => focusAt(place + 1),
      home: () => focusAt(0),
      end: () => focusAt(last),
    };
    const combo = comboOf(event);
    const id = commandOf(combo);
    // Na faixa, a aba que anda é a que está com o foco, e não a do documento à vista.
    if (id === "moveTabLeft") commands[combo] = () => this.host.move(view, place - 1);
    if (id === "moveTabRight") commands[combo] = () => this.host.move(view, place + 1);
    const command = commands[combo];
    if (!command) return;
    event.preventDefault();
    event.stopPropagation();
    command();
  }
}

/** O nome na aba: apertado, ele perde o meio, e não o fim, que é o que distingue os parecidos. */
function nameLabel(name: string): HTMLElement {
  const { start, end, extension } = splitName(name);
  return el("span", { class: "tab-name" }, [
    el("span", { class: "tab-stem" }, [
      el("span", { class: "tab-start", text: start }),
      el("span", { text: end }),
    ]),
    el("span", { text: extension }),
  ]);
}
