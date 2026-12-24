// As seções da barra lateral: a faixa em que se escolhe uma e o painel da que está à vista.
//
// Quem acrescenta uma seção diz o nome, o ícone e como montar o conteúdo. A faixa, o teclado, a
// rolagem e a hora de montar são daqui: um documento aberto só para ler não paga por seção que
// ninguém abriu.

import { el } from "./dom";
import { type IconName, icon } from "./icons";

/** O `id` da seção das ocorrências da busca, que a barra de ferramentas também abre. */
export const MATCHES = "matches";

export interface SidebarContent {
  /** O conteúdo apareceu ou sumiu: outra seção foi escolhida, ou a barra abriu ou fechou. */
  setShown?(shown: boolean): void;
  destroy?(): void;
}

export interface SidebarSection {
  readonly id: string;
  /** O nome, em uma palavra: é o que a faixa mostra e o leitor de tela diz. */
  readonly label: string;
  readonly icon: IconName;
  /** Monta o conteúdo em `panel`, que rola. Só é chamado quando a seção aparece, e uma vez. */
  readonly create: (panel: HTMLElement) => SidebarContent;
}

interface Entry {
  readonly section: SidebarSection;
  readonly tab: HTMLButtonElement;
  readonly panel: HTMLElement;
  visible: boolean;
  content: SidebarContent | null;
}

/** Acima disto os nomes não cabem lado a lado, e só a seção à vista mostra o dela. */
const MAX_NAMED = 2;

let stripCount = 0;

export class SidebarSections {
  readonly strip = el("div", {
    class: "segmented",
    attrs: { role: "tablist", "aria-label": "Seções do painel" },
    on: { keydown: (event) => this.onKey(event) },
  });
  /** Onde ficam os painéis, um por seção. */
  readonly panels = el("div", { class: "sidebar-panels" });
  private readonly entries = new Map<string, Entry>();
  private readonly prefix: string;
  private shown: Entry | null = null;
  private open = false;

  /** `changed` quando outra seção fica à vista. */
  constructor(private readonly changed: () => void = () => undefined) {
    stripCount += 1;
    this.prefix = `sidebar-${stripCount}`;
  }

  /** O `id` da seção à vista. */
  get current(): string | null {
    return this.shown?.section.id ?? null;
  }

  /**
   * Acrescenta uma seção no fim da faixa. Com `visible` falso ela fica fora dela até
   * `setVisible`, para o que só alguns documentos têm.
   */
  add(section: SidebarSection, { visible = true }: { visible?: boolean } = {}): void {
    const tabId = `${this.prefix}-tab-${section.id}`;
    const panelId = `${this.prefix}-panel-${section.id}`;
    const tab = el(
      "button",
      {
        class: "segment",
        title: section.label,
        attrs: {
          type: "button",
          role: "tab",
          id: tabId,
          tabindex: "-1",
          "aria-label": section.label,
          "aria-controls": panelId,
          "aria-selected": "false",
        },
        on: { click: () => this.show(section.id) },
      },
      [icon(section.icon, 15), el("span", { class: "segment-label", text: section.label })],
    );
    const panel = el("div", {
      class: "sidebar-panel",
      attrs: { role: "tabpanel", id: panelId, "aria-labelledby": tabId },
    });
    tab.hidden = !visible;
    panel.hidden = true;
    this.entries.set(section.id, { section, tab, panel, visible, content: null });
    this.strip.append(tab);
    this.panels.append(panel);
    this.renderStrip();
    if (!this.shown && visible) this.show(section.id);
  }

  /** Põe a seção à vista. A que não existe, ou está fora da faixa, não muda nada. */
  show(id: string): void {
    const next = this.entries.get(id);
    if (!next?.visible || next === this.shown) return;
    const before = this.shown;
    this.shown = next;
    if (before) {
      mark(before, false);
      if (this.open) before.content?.setShown?.(false);
    }
    mark(next, true);
    if (this.open) this.reveal(next);
    this.changed();
  }

  /** Tira a seção da faixa ou a devolve. Se era a que estava à vista, a primeira toma o lugar. */
  setVisible(id: string, visible: boolean): void {
    const entry = this.entries.get(id);
    if (!entry || entry.visible === visible) return;
    entry.visible = visible;
    const { activeElement } = document;
    const focused = entry.tab === activeElement || entry.panel.contains(activeElement);
    if (!visible && this.shown === entry) {
      const [first] = this.visibleEntries();
      if (first) this.show(first.section.id);
      // O que tinha o foco sai da tela, e ele não pode se perder no caminho.
      if (focused) first?.tab.focus();
    }
    entry.tab.hidden = !visible;
    this.renderStrip();
  }

  /** A barra abriu ou fechou: fechada, nada é montado nem atualizado. */
  setOpen(open: boolean): void {
    if (open === this.open) return;
    this.open = open;
    if (!this.shown) return;
    if (open) this.reveal(this.shown);
    else this.shown.content?.setShown?.(false);
  }

  destroy(): void {
    for (const { content } of this.entries.values()) content?.destroy?.();
    this.entries.clear();
    this.shown = null;
  }

  private reveal(entry: Entry): void {
    entry.content ??= entry.section.create(entry.panel);
    entry.content.setShown?.(true);
  }

  private visibleEntries(): Entry[] {
    return [...this.entries.values()].filter(({ visible }) => visible);
  }

  private renderStrip(): void {
    this.strip.classList.toggle("compact", this.visibleEntries().length > MAX_NAMED);
  }

  /** As setas trocam de seção, e o foco vai junto. */
  private onKey(event: KeyboardEvent): void {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const entries = this.visibleEntries();
    const from = entries.findIndex(({ tab }) => tab === event.target);
    const targets: Record<string, number> = {
      ArrowRight: from + 1,
      ArrowLeft: from - 1,
      Home: 0,
      End: -1,
    };
    const target = targets[event.key];
    if (from < 0 || target === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    const next = entries[(target + entries.length) % entries.length];
    if (!next) return;
    this.show(next.section.id);
    next.tab.focus();
  }
}

function mark({ tab, panel }: Entry, shown: boolean): void {
  tab.classList.toggle("active", shown);
  tab.setAttribute("aria-selected", String(shown));
  tab.tabIndex = shown ? 0 : -1;
  panel.hidden = !shown;
}
