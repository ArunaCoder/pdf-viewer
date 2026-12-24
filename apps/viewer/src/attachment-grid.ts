// A lista de anexos na tela: uma grade que é uma parada só do Tab. As setas andam pelas linhas e
// pelos botões de cada uma, e só existem no DOM as linhas à vista e a do teclado.

import type { ListRow, RowHit } from "./attachment-list";
import { isBlocked, RUNS_CODE } from "./attachment-notes";
import { attachmentIcon } from "./attachment-preview";
import { el } from "./dom";
import { excerptLine } from "./find-panel";
import { attachmentMeta, countLabel, splitFileName, typeLabel } from "./format";
import { oncePerFrame } from "./frame";
import { icon } from "./icons";
import type { Attachment } from "./ipc";
import { listTarget } from "./list-keys";
import { isLetter, Typeahead } from "./typeahead";
import { button, type MenuEntry, showMenu } from "./ui";
import { contentHeight, rowWindow, type Scroller, scrollToRow } from "./virtual-rows";

export interface GridHost {
  /** O gesto principal: o nome do anexo, ou o cartão dele. */
  activate(attachment: Attachment): void;
  save(attachment: Attachment): Promise<void>;
  /** Tudo o que se pode fazer com o anexo. */
  entries(attachment: Attachment): MenuEntry[];
  /** Marca ou desmarca o anexo; com `extend`, também o que está entre ele e o último marcado. */
  select(id: number, on: boolean, extend: boolean): void;
  /** Marca todos os que estão na lista. */
  selectShown(): void;
}

/**
 * A altura de uma linha, com o espaço até a seguinte; a da que tem lugar para a descrição; e a
 * da que tem lugar para o trecho que a busca achou.
 */
const ROW = 62;
const DESCRIBED_ROW = 80;
const HIT_ROW = 102;

/** Quantas linhas além das visíveis já ficam prontas, para a rolagem não mostrar vazio. */
const OVERSCAN = 3;

/** O que se alcança em cada linha, da esquerda para a direita. */
const CELLS = ["select", "name", "save", "more"] as const;
type Cell = (typeof CELLS)[number];

let gridCount = 0;

export class AttachmentGrid {
  readonly root = el("div", {
    class: "attachment-list",
    attrs: { role: "grid", "aria-label": "Lista de anexos" },
    on: {
      click: (event) => this.onClick(event),
      focusin: (event) => this.onFocus(event),
      keydown: (event) => this.onKey(event),
    },
  });
  private readonly prefix: string;
  private readonly typeahead = new Typeahead();
  private rows: ListRow[] = [];
  /** As posições, em `rows`, das linhas que são anexos. */
  private stops: number[] = [];
  /** As linhas que existem no DOM, pela posição em `rows`. */
  private readonly drawn = new Map<number, HTMLElement>();
  /** A linha e a célula em que o Tab entra. */
  private active = -1;
  private cell: Cell = "name";
  private selectable = false;
  private selected: ReadonlySet<number> = new Set();
  /** O anexo em destaque. */
  private revealed: number | null = null;
  private rowHeight = ROW;
  private readonly drawSoon = oncePerFrame(() => this.draw());
  /** A linha pedida com a aba oculta, onde não há como rolar até ela. */
  private late: number | null = null;
  private readonly resized = new ResizeObserver(() => {
    if (this.late !== null) this.moveTo(this.late);
    else this.drawSoon();
  });

  /** `scroller` é quem rola: a grade está dentro dele, com o que vier antes e depois dela. */
  constructor(
    private readonly scroller: HTMLElement,
    private readonly host: GridHost,
  ) {
    gridCount += 1;
    this.prefix = `attachment-${gridCount}`;
    scroller.addEventListener("scroll", () => this.drawSoon());
    this.resized.observe(scroller);
  }

  destroy(): void {
    this.resized.disconnect();
  }

  /** Mostra `rows`; com `selectable`, cada anexo tem a caixa de seleção. */
  show(rows: ListRow[], selectable: boolean): void {
    const current = this.idAt(this.active);
    const focused = this.root.contains(document.activeElement);
    this.reuse(rows, selectable === this.selectable);
    this.rows = rows;
    this.selectable = selectable;
    this.stops = rows.flatMap(({ kind }, index) => (kind === "attachment" ? [index] : []));
    this.active = this.indexOf(current) ?? this.stops[0] ?? -1;
    this.late = null;
    if (!selectable && this.cell === "select") this.cell = "name";
    this.rowHeight = heightFor(rows);
    this.root.style.setProperty("--row", `${this.rowHeight}px`);
    this.root.style.height = `${contentHeight(rows.length, this.rowHeight)}px`;
    this.root.hidden = rows.length === 0;
    this.root.setAttribute("aria-rowcount", String(rows.length));
    if (selectable) this.root.setAttribute("aria-multiselectable", "true");
    else this.root.removeAttribute("aria-multiselectable");
    this.draw();
    if (focused && !this.root.contains(document.activeElement)) {
      this.cellAt(this.active)?.focus({ preventScroll: true });
    }
  }

  /**
   * Leva para a posição nova o que já está desenhado e continua igual. A busca refaz a lista a
   * cada anexo que termina: a linha recriada debaixo do mouse perderia o clique que começou nela.
   */
  private reuse(rows: ListRow[], sameCells: boolean): void {
    const before = new Map<Attachment, { hit: RowHit | null; node: HTMLElement }>();
    for (const [index, node] of this.drawn) {
      const row = this.rows[index];
      if (sameCells && row?.kind === "attachment") before.set(row.attachment, { ...row, node });
      else node.remove();
    }
    this.drawn.clear();
    rows.forEach((row, index) => {
      const old = row.kind === "attachment" ? before.get(row.attachment) : undefined;
      if (row.kind !== "attachment" || !old || old.hit !== row.hit) return;
      before.delete(row.attachment);
      old.node.setAttribute("aria-rowindex", String(index + 1));
      this.drawn.set(index, old.node);
    });
    for (const { node } of before.values()) node.remove();
  }

  /** Os anexos da lista, na ordem em que aparecem. */
  get shownIds(): number[] {
    return this.stops.flatMap((index) => this.idAt(index) ?? []);
  }

  mark(selected: ReadonlySet<number>): void {
    this.selected = selected;
    this.draw();
  }

  /** Destaca o anexo `id` e o traz à vista, sem levar o foco; `null` tira o destaque. */
  reveal(id: number | null): void {
    this.revealed = id;
    const index = this.indexOf(id);
    if (index === null) this.draw();
    else this.moveTo(index);
  }

  /** Leva o foco ao nome do anexo em que o Tab entraria; `false` se a lista está vazia. */
  focus(): boolean {
    if (this.active < 0) return false;
    this.cell = "name";
    this.moveTo(this.active);
    this.cellAt(this.active)?.focus({ preventScroll: true });
    return true;
  }

  // ── Posição ───────────────────────────────────────────────────────────────

  private attachmentAt(index: number): Attachment | null {
    const row = this.rows[index];
    return row?.kind === "attachment" ? row.attachment : null;
  }

  private idAt(index: number): number | null {
    return this.attachmentAt(index)?.id ?? null;
  }

  private indexOf(id: number | null): number | null {
    return this.stops.find((index) => this.idAt(index) === id) ?? null;
  }

  private view(): Scroller {
    const { scrollTop, clientHeight } = this.scroller;
    return { scrollTop: scrollTop - this.root.offsetTop, height: clientHeight };
  }

  private scrollTo(index: number): void {
    const target = scrollToRow(index, this.rows.length, this.rowHeight, this.view());
    this.scroller.scrollTop = target + this.root.offsetTop;
  }

  /** Põe o teclado na linha `index` e a traz à vista, com o que a apresenta em cima dela. */
  private moveTo(index: number): void {
    this.active = index;
    this.late = this.scroller.clientHeight === 0 ? index : null;
    if (index === this.stops[0]) this.scroller.scrollTop = 0;
    else if (this.rows[index - 1]?.kind === "folder") this.scrollTo(index - 1);
    this.scrollTo(index);
    this.draw();
  }

  // ── Linhas ────────────────────────────────────────────────────────────────

  /** As linhas que o DOM precisa ter, em ordem: as à vista, com sobra, e a do teclado. */
  private wanted(first: number, end: number): number[] {
    const from = Math.max(0, first - OVERSCAN);
    const to = Math.min(this.rows.length, end + OVERSCAN);
    const near = Array.from({ length: Math.max(0, to - from) }, (_, offset) => from + offset);
    // A linha do teclado fica mesmo fora da vista: sem ela, o foco cairia no nada.
    if (this.active < 0 || near.includes(this.active)) return near;
    return this.active < from ? [this.active, ...near] : [...near, this.active];
  }

  private draw(): void {
    const { first, end, topOf } = rowWindow(this.rows.length, this.rowHeight, this.view());
    const wanted = new Set(this.wanted(first, end));
    for (const [index, row] of this.drawn) {
      if (wanted.has(index)) continue;
      row.remove();
      this.drawn.delete(index);
    }
    // O leitor de tela lê na ordem do DOM. A linha que já está nele não sai do lugar: mover a
    // que tem o foco o tiraria dela.
    let previous: HTMLElement | null = null;
    for (const index of wanted) {
      const row = this.drawn.get(index) ?? this.build(index);
      if (!row.isConnected || row.previousElementSibling !== previous) {
        if (previous) previous.after(row);
        else this.root.prepend(row);
      }
      row.style.top = `${topOf(index)}px`;
      this.refresh(index, row);
      previous = row;
    }
  }

  private refresh(index: number, row: HTMLElement): void {
    const id = this.idAt(index);
    if (id === null) return;
    const chosen = this.selected.has(id);
    row.classList.toggle("selected", chosen);
    row.classList.toggle("revealed", id === this.revealed);
    if (this.selectable) row.setAttribute("aria-selected", String(chosen));
    const box = row.querySelector<HTMLInputElement>("input");
    if (box) box.checked = chosen;
    for (const cell of row.querySelectorAll<HTMLElement>("[data-cell]")) {
      cell.tabIndex = index === this.active && cell.dataset.cell === this.cell ? 0 : -1;
    }
  }

  private build(index: number): HTMLElement {
    const row = this.rows[index];
    const node =
      row?.kind === "attachment"
        ? this.attachmentRow(row.attachment, row.hit)
        : folderRow(row ?? null);
    node.setAttribute("aria-rowindex", String(index + 1));
    this.drawn.set(index, node);
    return node;
  }

  private attachmentRow(attachment: Attachment, hit: RowHit | null): HTMLElement {
    const { id, name, description, folder } = attachment;
    const blocked = isBlocked(attachment);
    const about = `${this.prefix}-${id}`;
    const more = button({
      icon: "more",
      title: "Mais opções",
      size: "sm",
      attrs: {
        "data-cell": "more" satisfies Cell,
        "aria-label": `Mais opções: ${name}`,
        "aria-haspopup": "menu",
        "aria-expanded": "false",
      },
      onClick: () => showMenu(more, this.host.entries(attachment)),
    });
    return el(
      "div",
      {
        class: `attachment kind-${attachment.kind}${blocked ? " blocked" : ""}`,
        attrs: { role: "row" },
        dataset: { attachment: String(id) },
        title: description === null ? name : `${name}\n${description}`,
      },
      [
        this.selectable ? selectCell(name) : null,
        el("div", { class: "attachment-main", attrs: { role: "gridcell" } }, [
          el("span", { class: "attachment-icon", attrs: { "aria-hidden": "true" } }, [
            icon(attachmentIcon(attachment), 19),
            el("span", { class: "attachment-ext", text: typeLabel(attachment) }),
          ]),
          el("div", { class: "attachment-text" }, [
            el(
              "button",
              {
                class: "attachment-name",
                // As duas metades do nome seriam lidas como duas palavras.
                attrs: {
                  type: "button",
                  "data-cell": "name" satisfies Cell,
                  "aria-label": name,
                  "aria-describedby": about,
                },
              },
              nameParts(name),
            ),
            el("span", { class: "attachment-about", attrs: { id: about } }, [
              el("span", { class: "attachment-meta" }, [
                blocked ? el("strong", { class: "attachment-risk", text: RUNS_CODE }) : null,
                blocked ? " · " : null,
                attachmentMeta(attachment),
              ]),
              folder.length > 0
                ? el("span", { class: "visually-hidden", text: `, na pasta ${folder.join(", ")}` })
                : null,
              ...(hit === null ? [] : hitLines(hit)),
              description === null || hit !== null
                ? null
                : el("span", { class: "attachment-desc", text: description }),
            ]),
          ]),
        ]),
        // O nome do arquivo vai junto do gesto: fora da linha dele — no leitor de tela, na lista
        // de botões — "Salvar como…" não diria de qual anexo.
        el("div", { attrs: { role: "gridcell" } }, [
          button({
            icon: "download",
            title: "Salvar como…",
            size: "sm",
            attrs: {
              "data-cell": "save" satisfies Cell,
              "aria-label": `Salvar como…: ${name}`,
            },
            onClick: () => this.host.save(attachment),
          }),
        ]),
        el("div", { attrs: { role: "gridcell" } }, [more]),
      ],
    );
  }

  private cellAt(index: number): HTMLElement | null {
    return this.drawn.get(index)?.querySelector(`[data-cell="${this.cell}"]`) ?? null;
  }

  // ── Gestos ────────────────────────────────────────────────────────────────

  private indexAt(target: EventTarget | null): number {
    const row = (target as Element).closest<HTMLElement>(".attachment");
    return row ? (this.indexOf(Number(row.dataset.attachment)) ?? -1) : -1;
  }

  private onClick(event: MouseEvent): void {
    const target = event.target as Element;
    const attachment = this.attachmentAt(this.indexAt(target));
    if (!attachment) return;
    if (target instanceof HTMLInputElement) {
      this.host.select(attachment.id, target.checked, event.shiftKey);
    } else if (target.closest(".attachment-name") || !target.closest("button, label")) {
      // O segundo clique de um duplo clique cairia no que o primeiro abriu.
      if (event.detail <= 1) this.host.activate(attachment);
    }
  }

  private onFocus(event: FocusEvent): void {
    const target = event.target as HTMLElement;
    const cell = CELLS.find((name) => name === target.dataset.cell);
    if (!cell) return;
    this.cell = cell;
    this.active = this.indexAt(target);
    this.draw();
  }

  private onKey(event: KeyboardEvent): void {
    const index = this.indexAt(event.target);
    if (index < 0 || !this.act(event, index)) return;
    event.preventDefault();
    event.stopPropagation();
  }

  /** O que a tecla faz na linha `index`; `false` se ela não é da lista. */
  private act(event: KeyboardEvent, index: number): boolean {
    const { key } = event;
    if (event.altKey || event.metaKey) return false;
    if (this.selectable && this.actOnSelection(event, index)) return true;
    if (event.ctrlKey) return false;
    if (key === "ArrowLeft" || key === "ArrowRight") {
      this.moveAcross(key === "ArrowLeft" ? -1 : 1);
      return true;
    }
    if (isLetter(event) && (key !== " " || this.typeahead.typing)) {
      this.type(key, index);
      return true;
    }
    const target = listTarget(key, this.stops.indexOf(index), {
      count: this.stops.length,
      screen: Math.floor(this.scroller.clientHeight / this.rowHeight),
    });
    if (target === null) return false;
    this.focusAt(this.stops[target]);
    return true;
  }

  /** Ctrl+A marca todos, e Shift+Espaço, a linha; `false` se a tecla não é de seleção. */
  private actOnSelection(event: KeyboardEvent, index: number): boolean {
    if (event.ctrlKey) {
      if (event.shiftKey || event.key.toLowerCase() !== "a") return false;
      this.host.selectShown();
      return true;
    }
    const id = this.idAt(index);
    if (event.key !== " " || !event.shiftKey || id === null) return false;
    this.host.select(id, !this.selected.has(id), false);
    return true;
  }

  private focusAt(index: number | undefined): void {
    if (index === undefined) return;
    this.moveTo(index);
    this.cellAt(index)?.focus({ preventScroll: true });
  }

  private moveAcross(step: 1 | -1): void {
    const cells = CELLS.filter((cell) => cell !== "select" || this.selectable);
    const next = cells[cells.indexOf(this.cell) + step];
    if (!next) return;
    this.cell = next;
    this.focusAt(this.active);
  }

  private type(letter: string, index: number): void {
    const names = this.stops.map((stop) => this.attachmentAt(stop)?.name ?? "");
    this.focusAt(this.stops[this.typeahead.next(letter, names, this.stops.indexOf(index))]);
  }
}

function heightFor(rows: ListRow[]): number {
  const some = (test: (row: Extract<ListRow, { kind: "attachment" }>) => boolean): boolean =>
    rows.some((row) => row.kind === "attachment" && test(row));
  if (some(({ hit }) => hit !== null)) return HIT_ROW;
  return some(({ attachment }) => attachment.description !== null) ? DESCRIBED_ROW : ROW;
}

/** Quantas vezes o termo aparece no anexo, onde começa e o trecho. */
function hitLines({ text, page, excerpt }: RowHit): HTMLElement[] {
  const count = el("span", { class: "attachment-hit" }, [
    text,
    page === null
      ? null
      : el("span", { class: "visually-hidden", text: ", a primeira na página " }),
    page === null ? null : el("span", { attrs: { "aria-hidden": "true" }, text: " · p. " }),
    page === null ? null : page.toLocaleString("pt-BR"),
  ]);
  return excerpt === null ? [count] : [count, excerptLine(excerpt)];
}

function selectCell(name: string): HTMLElement {
  return el("div", { attrs: { role: "gridcell" } }, [
    // O rótulo é a área em volta da caixa, que sozinha é pequena para o dedo e para o mouse.
    el("label", { class: "attachment-check" }, [
      el("input", {
        attrs: {
          type: "checkbox",
          "data-cell": "select" satisfies Cell,
          "aria-label": `Selecionar ${name}`,
        },
      }),
    ]),
  ]);
}

function folderRow(row: ListRow | null): HTMLElement {
  const [path, count] = row?.kind === "folder" ? [row.path, row.count] : [[], 0];
  const name = path.join(" › ");
  return el("div", { class: "attachment-folder", attrs: { role: "row" }, title: name }, [
    el("div", { attrs: { role: "rowheader", "aria-colspan": String(CELLS.length) } }, [
      icon("folder-open", 16),
      el("span", { class: "folder-name", text: name }),
      el("span", { class: "folder-count", text: countLabel(count, "arquivo", "arquivos") }),
    ]),
  ]);
}

/** O nome com a extensão sempre à vista, por mais comprido que ele seja. */
function nameParts(name: string): HTMLElement[] {
  const [head, tail] = splitFileName(name);
  return [
    el("span", { class: "name-head", text: head }),
    el("span", { class: "name-tail", text: tail }),
  ];
}
