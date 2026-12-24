// As ocorrências da busca na prévia de um anexo: destacadas no texto, com a barra que anda de uma
// à outra. O destaque é o do CSS (`::highlight`), que pinta o texto sem mexer nele.

import type { FoundIn } from "./attachment-search-view";
import { createBreather } from "./breather";
import { commandOf } from "./commands";
import { clear, el } from "./dom";
import { excerpt, type PageMatch } from "./find-results";
import { icon } from "./icons";
import { rangeOf, type ShownText, shownText } from "./preview-text";
import { comboOf } from "./shortcuts";
import { searchPages } from "./text-search";
import { button } from "./ui";

/** Os nomes dos destaques em `styles/preview.css`. */
const ALL = "preview-match";
const CURRENT = "preview-match-current";

/** Quantas ocorrências se pintam de cada lado da atual; todas elas travariam um texto enorme. */
const PAINTED = 1000;

/** Quanto de um texto comprido se mostra por vez, e quanto antes da ocorrência ele começa. */
const MAX_SHOWN_CHARS = 400_000;
const LEAD = 2_000;

/** O que está na tela em volta de uma ocorrência, e onde isso começa no texto inteiro. */
type Show = (match: PageMatch) => ShownText & { offset: number };

export class PreviewFind {
  private readonly count = el("span");
  private readonly spoken = el("span", { class: "visually-hidden" });
  readonly root: HTMLElement;
  private text = "";
  private show: Show | null = null;
  private readonly matches: PageMatch[] = [];
  private current = 0;
  private readonly abort = new AbortController();

  /** `dialog` é quem recebe as teclas enquanto a prévia está aberta. */
  constructor(
    private readonly found: FoundIn,
    dialog: HTMLElement,
  ) {
    const term = found.term.query.trim();
    this.root = el(
      "div",
      { class: "preview-find", attrs: { role: "group", "aria-label": "Ocorrências" } },
      [
        icon("search", 15),
        el("strong", { class: "preview-find-term", text: term, title: term }),
        el("span", { class: "preview-find-count", attrs: { role: "status" } }, [
          this.count,
          this.spoken,
        ]),
        button({
          icon: "chevron-up",
          command: "findPrevious",
          size: "sm",
          onClick: () => this.step(-1),
        }),
        button({
          icon: "chevron-down",
          command: "findNext",
          size: "sm",
          onClick: () => this.step(1),
        }),
      ],
    );
    dialog.addEventListener("keydown", (event) => {
      const command = commandOf(comboOf(event));
      if (command !== "findNext" && command !== "findPrevious") return;
      event.preventDefault();
      event.stopPropagation();
      this.step(command === "findNext" ? 1 : -1);
    });
  }

  /** Mostra em `stage` o texto que a busca leu, na primeira ocorrência. */
  async showText(stage: HTMLElement): Promise<void> {
    const { pages } = await this.found.read();
    const pre = el("pre", { class: "preview-text" });
    const note = el("p", { class: "preview-note" });
    clear(stage);
    stage.append(pre, note);
    await this.start(pages[0] ?? "", excerptOf(pages[0] ?? "", pre, note));
  }

  /** Destaca as ocorrências no documento que `stage` já mostra, e vai à primeira. */
  async showDocument(stage: HTMLElement): Promise<void> {
    const shown = { ...shownText(stage), offset: 0 };
    await this.start(shown.text, () => shown);
  }

  close(): void {
    this.abort.abort();
    CSS.highlights.delete(ALL);
    CSS.highlights.delete(CURRENT);
  }

  private async start(text: string, show: Show): Promise<void> {
    this.text = text;
    this.show = show;
    const { signal } = this.abort;
    await searchPages(
      [text],
      this.found.term,
      { signal, breathe: createBreather() },
      (_, matches) => {
        for (const match of matches) this.matches.push(match);
      },
    );
    this.goTo(0);
  }

  private step(by: 1 | -1): void {
    const { length } = this.matches;
    if (length > 0) this.goTo((this.current + by + length) % length);
  }

  private goTo(index: number): void {
    const match = this.matches[index];
    if (!match || !this.show) return;
    this.current = index;
    const [position, total] = [index + 1, this.matches.length].map((n) =>
      n.toLocaleString("pt-BR"),
    );
    this.count.textContent = `${position} de ${total}`;
    const { before, match: words, after } = excerpt(this.text, match);
    this.spoken.textContent = `: ${before}${words}${after}`;

    const shown = this.show(match);
    const end = shown.offset + shown.text.length;
    const rangesOf = (matches: PageMatch[]): Range[] =>
      matches
        .filter((one) => one.index >= shown.offset && one.index + one.length <= end)
        .map((one) => rangeOf(shown, { index: one.index - shown.offset, length: one.length }))
        .filter((range) => range !== null);
    const near = [
      ...this.matches.slice(Math.max(0, index - PAINTED), index),
      ...this.matches.slice(index + 1, index + 1 + PAINTED),
    ];
    CSS.highlights.set(ALL, new Highlight(...rangesOf(near)));
    const [target] = rangesOf([match]);
    CSS.highlights.set(CURRENT, new Highlight(...(target ? [target] : [])));
    if (target) reveal(target);
  }
}

/** De um texto comprido, põe em `pre` só o trecho em volta da ocorrência, e diz isso em `note`. */
function excerptOf(full: string, pre: HTMLElement, note: HTMLElement): Show {
  let shown = { text: "", segments: [] as ShownText["segments"], offset: 0 };
  note.hidden = true;
  return ({ index, length }) => {
    const { offset, text } = shown;
    if (text !== "" && index >= offset && index + length <= offset + text.length) return shown;
    const from = full.length <= MAX_SHOWN_CHARS ? 0 : Math.max(0, index - LEAD);
    // Do começo de uma linha, quando há um por perto.
    const line = from === 0 ? -1 : full.indexOf("\n", from);
    const start = line >= 0 && line < index ? line + 1 : from;
    const slice = full.slice(start, start + MAX_SHOWN_CHARS);
    const node = document.createTextNode(slice);
    pre.replaceChildren(node);
    note.hidden = slice.length === full.length;
    note.textContent =
      "Só aparece aqui o trecho do texto em volta da ocorrência. Salve o arquivo para ver tudo.";
    shown = {
      text: slice,
      segments: [{ start: 0, node, offset: 0, length: slice.length }],
      offset: start,
    };
    return shown;
  };
}

/** Rola até `range` ficar no meio de quem o rola. */
function reveal(range: Range): void {
  let box = range.startContainer.parentElement;
  while (
    box &&
    (box.scrollHeight <= box.clientHeight || getComputedStyle(box).overflowY !== "auto")
  ) {
    box = box.parentElement;
  }
  if (!box) return;
  const place = range.getBoundingClientRect();
  const view = box.getBoundingClientRect();
  box.scrollTop += place.top - view.top - (view.height - place.height) / 2;
}
