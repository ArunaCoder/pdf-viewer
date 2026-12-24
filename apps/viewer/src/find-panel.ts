// A lista de ocorrências da busca, como uma seção da barra lateral. A lista é uma parada só do
// Tab: as setas andam por ela, e Enter ou o clique leva o documento até a ocorrência.

import type { DocumentFind } from "./document-find";
import { el } from "./dom";
import type { Excerpt } from "./find-results";
import { FIND_OPTION_NAMES, formatCount, NO_TEXT_TO_SEARCH } from "./find-texts";
import { oncePerFrame } from "./frame";
import { icon } from "./icons";
import { listTarget } from "./list-keys";
import type { SidebarContent } from "./sidebar-sections";
import { contentHeight, rowWindow, scrollToRow } from "./virtual-rows";

export interface FindPanelHost {
  readonly search: DocumentFind;
  /** `false` quando o documento parece digitalizado. */
  hasText(): boolean | null;
  /** O número que se mostra para a página `page`, a partir de 1. */
  pageName(page: number): string;
  /** Vai à ocorrência na posição `index` da lista. */
  goToMatch(index: number): void;
}

/** A altura de uma linha, em pixels: a de `.find-result`, em `styles/find.css`. */
const ROW = 52;

const SEARCHING = "Procurando…";

/** As opções que deixam ocorrências de fora, e podem explicar a lista vazia. */
const RESTRICTIONS = ["caseSensitive", "matchDiacritics", "entireWord"] as const;

let panelCount = 0;

export class FindPanel implements SidebarContent {
  private readonly summary = el("div", { class: "find-summary" });
  private readonly note = el("div", { class: "empty-note" }, [icon("search", 22)]);
  private readonly noteText = el("p");
  private readonly rows = el("div", { class: "find-rows", attrs: { role: "presentation" } });
  private readonly list = el(
    "div",
    {
      class: "find-list",
      attrs: { role: "listbox", tabindex: "0", "aria-label": "Ocorrências" },
      on: {
        scroll: () => this.drawSoon(),
        keydown: (event) => this.onKey(event),
        focus: () => this.enter(),
        click: (event) => this.onClick(event),
      },
    },
    [this.rows],
  );
  readonly root = el("div", { class: "find-panel" }, [this.summary, this.note, this.list]);
  /** As linhas que existem, pela posição na lista. */
  private readonly drawn = new Map<number, HTMLElement>();
  private readonly prefix: string;
  /** A linha em que as setas estão. */
  private active = -1;
  /** A ocorrência em destaque no documento. */
  private current = -1;
  /** A busca a que as linhas desenhadas pertencem. */
  private generation = -1;
  private shown = false;
  private readonly resized = new ResizeObserver(() => this.drawSoon());

  /** Redesenha no próximo quadro: a busca avisa a cada página, e são milhares. */
  readonly update = oncePerFrame(() => this.render());
  private readonly drawSoon = oncePerFrame(() => this.draw());

  constructor(private readonly host: FindPanelHost) {
    panelCount += 1;
    this.prefix = `find-${panelCount}`;
    this.note.append(this.noteText);
    this.resized.observe(this.list);
  }

  setShown(shown: boolean): void {
    this.shown = shown;
    if (shown) this.render();
  }

  destroy(): void {
    this.resized.disconnect();
    this.shown = false;
  }

  /** O documento disse que nome dá às páginas. */
  renamePages(): void {
    this.forget();
    this.update();
  }

  /** Leva o foco à lista; `false` se ela está vazia. */
  focus(): boolean {
    this.render();
    if (this.list.hidden) return false;
    this.list.focus();
    return true;
  }

  // ── Estado ────────────────────────────────────────────────────────────────

  private render(): void {
    if (!this.shown) return;
    const { search } = this.host;
    const { results } = search;
    const idle = search.state.status === "idle";
    if (results.generation !== this.generation) {
      this.generation = results.generation;
      this.forget();
      this.active = -1;
      this.current = -1;
      this.list.scrollTop = 0;
    }
    const note = this.emptyText();
    this.note.hidden = note === "";
    if (this.noteText.textContent !== note) this.noteText.textContent = note;
    this.list.hidden = idle || results.total === 0;
    this.summary.textContent = this.list.hidden
      ? ""
      : results.stale
        ? SEARCHING
        : formatCount(results, search.state.searching);
    // Antes de ir à ocorrência em destaque: a lista só rola até onde tem altura.
    this.rows.style.height = `${contentHeight(results.total, ROW)}px`;
    if (!results.stale) this.follow(search.current);
    this.draw();
  }

  /** O que dizer no lugar da lista; vazio quando há o que listar. */
  private emptyText(): string {
    const { search } = this.host;
    const { query, status, searching } = search.state;
    if (this.host.hasText() === false) return NO_TEXT_TO_SEARCH;
    if (status === "idle") return "Digite no campo de busca, e as ocorrências aparecem aqui.";
    if (search.results.total > 0) return "";
    if (searching) return SEARCHING;
    const active = RESTRICTIONS.filter((option) => search.options[option]);
    const missing = `Nenhum resultado para “${query.trim()}”.`;
    if (active.length === 0) return missing;
    const names = active.map((option) => FIND_OPTION_NAMES[option]);
    return `${missing} Opções ligadas: ${names.join(", ")}.`;
  }

  /** A ocorrência em destaque mudou no documento: a lista vai até ela. */
  private follow(current: number): void {
    if (current === this.current) return;
    this.current = current;
    if (current >= 0) this.moveTo(current);
  }

  private moveTo(index: number): void {
    this.active = index;
    this.list.scrollTop = scrollToRow(index, this.host.search.results.total, ROW, this.view());
    this.draw();
  }

  private view(): { scrollTop: number; height: number } {
    return { scrollTop: this.list.scrollTop, height: this.list.clientHeight };
  }

  // ── Linhas ────────────────────────────────────────────────────────────────

  private draw(): void {
    if (!this.shown || this.list.hidden) return;
    const { total } = this.host.search.results;
    const rows = rowWindow(total, ROW, this.view());
    for (const [index, row] of this.drawn) {
      if (index >= rows.first && index < rows.end) continue;
      row.remove();
      this.drawn.delete(index);
    }
    for (let index = rows.first; index < rows.end; index += 1) {
      const row = this.drawn.get(index) ?? this.build(index);
      row.style.top = `${rows.topOf(index)}px`;
      row.setAttribute("aria-setsize", String(total));
      row.setAttribute("aria-selected", String(index === this.current));
      row.classList.toggle("active", index === this.active);
    }
    const active = this.drawn.get(this.active);
    if (active) this.list.setAttribute("aria-activedescendant", active.id);
    else this.list.removeAttribute("aria-activedescendant");
  }

  private build(index: number): HTMLElement {
    const { results } = this.host.search;
    const page = this.host.pageName((results.at(index)?.page ?? 0) + 1);
    const row = el(
      "div",
      {
        class: "find-result",
        dataset: { index: String(index) },
        attrs: {
          role: "option",
          id: `${this.prefix}-${index}`,
          "aria-posinset": String(index + 1),
        },
      },
      [
        excerptLine(results.excerptAt(index)),
        el("span", { class: "find-page" }, [
          el("span", { class: "visually-hidden", text: ", página " }),
          el("span", { attrs: { "aria-hidden": "true" }, text: "p. " }),
          page,
        ]),
      ],
    );
    this.drawn.set(index, row);
    this.rows.append(row);
    return row;
  }

  private forget(): void {
    this.drawn.clear();
    this.rows.replaceChildren();
  }

  // ── Gestos ────────────────────────────────────────────────────────────────

  private enter(): void {
    if (this.active < 0) this.moveTo(0);
    else this.draw();
  }

  private onClick(event: MouseEvent): void {
    const row = (event.target as Element).closest<HTMLElement>(".find-result");
    if (!row) return;
    this.active = Number(row.dataset.index);
    this.host.goToMatch(this.active);
  }

  private onKey(event: KeyboardEvent): void {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const { total } = this.host.search.results;
    const screen = Math.floor(this.list.clientHeight / ROW);
    const target = listTarget(event.key, this.active, { count: total, screen });
    if (target !== null) this.moveTo(target);
    else if (event.key === "Enter" || event.key === " ") this.host.goToMatch(this.active);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
}

/** O trecho com o termo em destaque. O texto é do PDF, e a direção dele também. */
function excerptLine(excerpt: Excerpt | null): HTMLElement {
  return el("span", { class: "find-excerpt", attrs: { dir: "auto" } }, [
    excerpt?.before,
    excerpt && el("mark", { text: excerpt.match }),
    excerpt?.after,
  ]);
}
