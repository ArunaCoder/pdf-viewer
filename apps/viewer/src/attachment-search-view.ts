// A busca no conteúdo dos anexos, no painel: as opções embaixo do campo, o andamento em cima da
// lista e, embaixo dela, o que não foi buscado. O campo e a lista são os do painel, que os usa
// também para o filtro pelo nome.

import type { ContentHits, RowHit } from "./attachment-list";
import { AttachmentSearch, type Outcome } from "./attachment-search";
import {
  partialNotes,
  progressText,
  refusalGroups,
  rowHit,
  summaryText,
  type Tally,
  tally,
} from "./attachment-search-notes";
import { clear, el } from "./dom";
import { FIND_OPTION_NAMES, FIND_RESTRICTIONS } from "./find-texts";
import { countLabel, originLabel } from "./format";
import { icon } from "./icons";
import type { Attachment, AttachmentListing } from "./ipc";
import type { Reading } from "./searchable-text";
import type { Term } from "./text-search";
import { button, type MenuEntry, showMenu } from "./ui";

export interface ContentSearchHost {
  documentId: number;
  /** Os anexos na ordem em que a lista os mostra. */
  inOrder(): Attachment[];
  /** O que a lista mostra mudou; com `restarted`, porque começou outra busca. */
  changed(restarted: boolean): void;
  /** Ligou-se ou desligou-se a busca no conteúdo. */
  switched(): void;
  /** Diz `text` a quem não vê a tela. */
  announce(text: string): void;
  open(attachment: Attachment): void;
  /** Leva o foco ao campo, quando o botão que o tinha sai da tela. */
  focusField(): void;
}

/** O termo que a busca achou no anexo, para abri-lo nele. */
export interface FoundIn {
  term: Term;
  /** O texto em que ele foi achado. */
  read(): Promise<Reading>;
}

/** Quanto se espera a pessoa parar de digitar. */
const TYPING_MS = 300;
/** De quanto em quanto a lista se refaz enquanto os anexos terminam. */
const RENDER_MS = 120;
/** De quanto em quanto o andamento é dito a quem não vê a tela. */
const SPEECH_MS = 10_000;

export class ContentSearch {
  private readonly box = el("input", {
    attrs: { type: "checkbox" },
    on: { change: () => this.setOn(this.box.checked) },
  });
  private readonly optionsButton = button({
    icon: "more",
    title: "Opções de busca",
    size: "sm",
    attrs: { "aria-haspopup": "menu", "aria-expanded": "false" },
    onClick: () => this.menu(),
  });
  /** Embaixo do campo: se a busca vai ao conteúdo, e com que exigências. */
  readonly controls = el("div", { class: "attachment-content" }, [
    el("label", {}, [this.box, "Buscar também no conteúdo"]),
    this.optionsButton,
  ]);
  /** Quantos já terminaram; um giro, redesenhado sem parar, tiraria quadros de quem está lendo. */
  private readonly bar = el("progress", { attrs: { "aria-hidden": "true" } });
  private readonly progressLine = el("span");
  private readonly readingLine = el("span", { class: "attachment-reading" });
  private readonly action = button({
    label: "Parar",
    size: "sm",
    onClick: () => (this.search.running ? this.search.stop() : this.search.resume()),
  });
  /** Em cima da lista: o andamento e, no fim, o resultado. */
  readonly progress = el("div", { class: "attachment-progress" }, [
    el("p", {}, [this.progressLine, this.readingLine]),
    this.action,
    this.bar,
  ]);
  private readonly refused = leftover(true);
  private readonly partial = leftover(false);
  /** Embaixo da lista: o que não foi buscado, ou só em parte. */
  readonly leftovers = el("div", {}, [this.refused.root, this.partial.root]);

  private readonly search: AttachmentSearch;
  private readonly options = { caseSensitive: false, matchDiacritics: false, entireWord: false };
  private listing: AttachmentListing | null = null;
  private query = "";
  /** A linha de cada resultado, uma só enquanto ele não muda. */
  private readonly hitOf = new WeakMap<Outcome, RowHit>();
  private typing = 0;
  private rendering = 0;
  private speaking = 0;
  /** A busca que começou e ainda não apareceu na lista. */
  private fresh = false;

  constructor(private readonly host: ContentSearchHost) {
    this.search = new AttachmentSearch(host.documentId, () => this.searchChanged());
    this.render();
  }

  destroy(): void {
    this.reset();
  }

  /** Se a busca vai ao conteúdo. */
  get on(): boolean {
    return this.box.checked;
  }

  setOn(on: boolean): void {
    this.box.checked = on;
    this.reset();
    this.host.switched();
    if (on) this.restart();
  }

  /** Vem outra lista de anexos: a busca que havia era da anterior. */
  setListing(listing: AttachmentListing): void {
    this.listing = listing;
    this.reset();
    this.restart();
  }

  /** O texto do campo mudou; com `now`, sem esperar a pessoa parar de digitar. */
  type(query: string, now = false): void {
    if (query === this.query && !now) return;
    this.query = query;
    window.clearTimeout(this.typing);
    if (!this.on) return;
    if (query.trim() === "") this.reset();
    else if (now) this.restart();
    else this.typing = window.setTimeout(() => this.restart(), TYPING_MS);
  }

  /** O que a busca diz de cada anexo; `null` quando a lista é só a do filtro. */
  get hits(): ContentHits | null {
    if (this.search.term === null) return null;
    return new Map([...this.search.outcomes].map(([id, outcome]) => [id, this.hitFor(outcome)]));
  }

  foundIn(attachment: Attachment): FoundIn | null {
    const { term } = this.search;
    const outcome = this.search.outcomes.get(attachment.id);
    if (term === null || outcome?.kind !== "searched" || !outcome.first) return null;
    return { term, read: () => this.search.read(attachment) };
  }

  private hitFor(outcome: Outcome): RowHit {
    const known = this.hitOf.get(outcome);
    if (known) return known;
    const hit = rowHit(outcome);
    this.hitOf.set(outcome, hit);
    return hit;
  }

  // ── Andamento ─────────────────────────────────────────────────────────────

  private restart(): void {
    window.clearTimeout(this.typing);
    if (!this.on || this.query.trim() === "" || !this.listing?.attachments.length) return;
    this.fresh = true;
    window.clearInterval(this.speaking);
    this.speaking = window.setInterval(() => this.speakProgress(), SPEECH_MS);
    this.search.start(this.host.inOrder(), { query: this.query, options: { ...this.options } });
  }

  /** Esquece a busca e o que ela disse. */
  private reset(): void {
    window.clearTimeout(this.typing);
    this.search.clear();
    this.render();
  }

  private searchChanged(): void {
    // O fim aparece na hora; o caminho até ele, aos poucos, para a lista não piscar.
    if (!this.search.running) this.render();
    else if (this.rendering === 0) {
      this.rendering = window.setTimeout(() => this.render(), RENDER_MS);
    }
  }

  private render(): void {
    window.clearTimeout(this.rendering);
    this.rendering = 0;
    const { term, running, reading } = this.search;
    this.optionsButton.hidden = !this.on;
    this.progress.hidden = term === null;
    this.leftovers.hidden = term === null;
    const narrowing = FIND_RESTRICTIONS.filter((option) => this.options[option]);
    const names = narrowing.map((option) => FIND_OPTION_NAMES[option]).join(", ");
    this.optionsButton.classList.toggle("active", narrowing.length > 0);
    this.optionsButton.title = ["Opções de busca", names].filter(Boolean).join(": ");
    this.optionsButton.setAttribute("aria-label", this.optionsButton.title);
    if (!running) window.clearInterval(this.speaking);
    if (term === null) return;
    const sum = this.sum();
    const text = this.statusText(sum);
    this.progressLine.textContent = text;
    this.readingLine.textContent = running && reading !== null ? ` Lendo ${reading}` : "";
    this.bar.hidden = !running;
    this.bar.max = sum.total;
    this.bar.value = sum.settled;
    this.renderAction();
    this.renderLeftovers();
    if (!running) this.host.announce(`Busca por “${term.query.trim()}”: ${text}`);
    const restarted = this.fresh;
    this.fresh = false;
    this.host.changed(restarted);
  }

  private renderAction(): void {
    const { running, resumable } = this.search;
    const label = this.action.querySelector("span");
    if (label) label.textContent = running ? "Parar" : "Continuar a busca";
    const hidden = !running && resumable === 0;
    if (hidden && document.activeElement === this.action) this.host.focusField();
    this.action.hidden = hidden;
  }

  private sum(): Tally {
    return tally(this.search.outcomes.values(), this.listing?.unreadable.length ?? 0);
  }

  private statusText(sum: Tally): string {
    if (this.search.running) return progressText(sum);
    return summaryText(sum, this.listing?.incomplete ?? false);
  }

  private speakProgress(): void {
    if (this.search.running) this.host.announce(this.statusText(this.sum()));
  }

  // ── O que ficou de fora ───────────────────────────────────────────────────

  private renderLeftovers(): void {
    const { attachments = [], unreadable = [] } = this.listing ?? {};
    const { outcomes } = this.search;
    const groups = refusalGroups(attachments, outcomes);
    const refused = groups.reduce((sum, group) => sum + group.attachments.length, 0);
    this.refused.show(
      countLabel(refused + unreadable.length, "anexo não foi buscado", "anexos não foram buscados"),
      [
        ...groups.map((group) =>
          el("li", {}, [
            el("p", { text: group.reason }),
            el(
              "ul",
              {},
              group.attachments.map((attachment) => el("li", {}, [this.opener(attachment)])),
            ),
          ]),
        ),
        unreadable.length > 0
          ? el("li", {}, [
              el("p", { text: "O PDF cita o arquivo, mas o conteúdo não está nele" }),
              el(
                "ul",
                {},
                unreadable.map(({ name, origin }) =>
                  el("li", { text: `${name ?? "Arquivo sem nome"} · ${originLabel(origin)}` }),
                ),
              ),
            ])
          : null,
      ],
    );
    const notes = partialNotes(attachments, outcomes);
    this.partial.show(
      countLabel(
        notes.length,
        "anexo foi buscado só em parte",
        "anexos foram buscados só em parte",
      ),
      notes.map(({ attachment, text }) =>
        el("li", {}, [this.opener(attachment), el("p", { text })]),
      ),
    );
  }

  private opener(attachment: Attachment): HTMLElement {
    return el("button", {
      class: "attachment-link",
      text: attachment.name,
      attrs: { type: "button" },
      on: { click: () => this.host.open(attachment) },
    });
  }

  private menu(): void {
    showMenu(
      this.optionsButton,
      FIND_RESTRICTIONS.map(
        (option): MenuEntry => ({
          label: FIND_OPTION_NAMES[option],
          kind: "toggle",
          checked: this.options[option],
          run: () => {
            this.options[option] = !this.options[option];
            this.render();
            this.restart();
          },
        }),
      ),
    );
  }
}

interface Leftover {
  root: HTMLElement;
  /** Mostra os itens embaixo de `title`; sem nenhum, some. */
  show(title: string, items: Array<HTMLElement | null>): void;
}

/** Uma lista que se recolhe, e que fica como a pessoa a deixou enquanto a busca a enche. */
function leftover(open: boolean): Leftover {
  const title = el("span");
  const summary = el("summary", {}, [icon("chevron-right", 14), title]);
  const items = el("ul");
  const root = el("details", { class: "attachment-leftover" }, [summary, items]);
  root.open = open;
  let shown = "";
  return {
    root,
    show(text, children) {
      const present = children.filter((child) => child !== null);
      root.hidden = present.length === 0;
      title.textContent = text;
      const next = present.map((child) => child.textContent).join("\n");
      if (next === shown) return;
      shown = next;
      const focused = items.contains(document.activeElement) ? document.activeElement : null;
      clear(items);
      items.append(...present);
      if (!focused) return;
      const same = [...items.querySelectorAll("button")].find(
        (link) => link.textContent === focused.textContent,
      );
      (same ?? summary).focus({ preventScroll: true });
    },
  };
}
