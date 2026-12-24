// A faixa de abas. Cada documento tem uma aba só, do começo ao fim: o que muda nela é
// atualizado no lugar, porque o documento avisa de cada página e de cada resultado da busca, e
// refazer as abas a cada aviso trava a janela, tira o foco e perde o clique em andamento.

import { shortcutText } from "./commands";
import type { DocumentView } from "./document-view";
import { el } from "./dom";
import { icon } from "./icons";
import { button } from "./ui";

export interface TabStripHost {
  activate(view: DocumentView): void;
  close(view: DocumentView): void;
}

const UNSAVED = "Alterações não salvas";

interface Tab {
  readonly root: HTMLElement;
  /** O ponto do documento com alterações por salvar. */
  readonly unsaved: HTMLElement;
  readonly attachments: HTMLElement;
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

  constructor(private readonly host: TabStripHost) {}

  /** Deixa uma aba por documento, na ordem de `views`, com a de `active` em destaque. */
  sync(views: readonly DocumentView[], active: DocumentView | null): void {
    let focusLost = false;
    for (const [view, tab] of this.tabs) {
      if (views.includes(view)) continue;
      focusLost ||= tab.root.contains(document.activeElement);
      tab.root.remove();
      this.tabs.delete(view);
    }
    views.forEach((view, index) => {
      const { root } = this.tabOf(view);
      const place = this.root.children.item(index);
      if (place !== root) this.root.insertBefore(root, place);
      root.classList.toggle("active", view === active);
      root.setAttribute("aria-selected", String(view === active));
      root.tabIndex = view === active ? 0 : -1;
    });
    if (active !== this.active && active) {
      this.tabs.get(active)?.root.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    this.active = active;
    if (focusLost && active) this.tabs.get(active)?.root.focus();
  }

  /** Atualiza o que a aba mostra do documento. */
  update(view: DocumentView): void {
    const tab = this.tabs.get(view);
    if (!tab) return;
    const { modified, attachmentCount } = view.state;
    const count = attachmentCount ?? 0;
    const shown = `${modified} ${view.saver.saving} ${count}`;
    if (tab.shown === shown) return;
    tab.shown = shown;
    tab.unsaved.hidden = !modified;
    tab.unsaved.classList.toggle("saving", view.saver.saving);
    tab.attachments.hidden = count === 0;
    tab.attachments.title = `${count} anexo(s)`;
    // O nome próprio esconde do leitor de tela o que há dentro da aba, o ponto inclusive.
    tab.root.setAttribute(
      "aria-label",
      modified ? `${view.info.name}, ${UNSAVED.toLowerCase()}` : view.info.name,
    );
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
        el("span", { class: "tab-name", text: view.info.name }),
        attachments,
        closeButton,
      ],
    );
    return { root, unsaved, attachments, shown: "" };
  }

  /** As setas andam pelas abas sem trocar de documento; Enter ou espaço troca. */
  private onKey(event: KeyboardEvent, view: DocumentView): void {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const own = event.currentTarget as HTMLElement;
    const commands: Record<string, () => void> = {
      Enter: () => this.host.activate(view),
      " ": () => this.host.activate(view),
      Delete: () => this.host.close(view),
      ArrowLeft: () => (own.previousElementSibling as HTMLElement | null)?.focus(),
      ArrowRight: () => (own.nextElementSibling as HTMLElement | null)?.focus(),
      Home: () => (this.root.firstElementChild as HTMLElement | null)?.focus(),
      End: () => (this.root.lastElementChild as HTMLElement | null)?.focus(),
    };
    const command = commands[event.key];
    if (!command) return;
    event.preventDefault();
    event.stopPropagation();
    command();
  }
}
