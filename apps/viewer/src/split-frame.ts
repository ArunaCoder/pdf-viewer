// O que a tela dividida põe em volta dos dois documentos: o cabeçalho de cada um, que diz de quem
// é o lado e qual está em uso, e a divisória entre eles.

import type { DocumentView } from "./document-view";
import { el } from "./dom";
import { icon } from "./icons";
import { PANE_MIN, STACK_BELOW, shareAt } from "./split-size";
import { button } from "./ui";

/** Quanto a seta anda com a divisória, em pixels. */
const STEP = 16;
const HALF = 0.5;

export interface FrameHost {
  /** Liga ou desliga a rolagem dos dois juntos. */
  scrollTogether(): void;
  /** Desfaz a divisão. */
  unite(): void;
  /** Devolve o teclado ao documento em uso. */
  focus(): void;
}

/** Um lado da tela, com o nome que distingue o documento dos outros abertos. */
export interface Side {
  readonly view: DocumentView;
  readonly name: string;
}

interface Head {
  readonly root: HTMLElement;
  readonly name: HTMLElement;
  readonly inUse: HTMLElement;
}

export class SplitFrame {
  private readonly heads: readonly [Head, Head];
  private readonly linkButton: HTMLButtonElement;
  private readonly divider = el("div", {
    class: "split-divider",
    title: "Arraste para mudar o espaço de cada documento; dois cliques o dividem ao meio",
    attrs: { role: "separator", tabindex: "0", "aria-label": "Divisão entre os documentos" },
  });
  private readonly stacking = window.matchMedia(`(max-width: ${STACK_BELOW - 1}px)`);
  /** A fração do espaço que é do primeiro documento. */
  private share = HALF;
  private shown = false;

  constructor(
    private readonly stage: HTMLElement,
    host: FrameHost,
  ) {
    // Quem liga ou desliga com o mouse segue lendo, com o teclado no documento.
    const act = (run: () => void) => (event: MouseEvent) => {
      if (event.detail > 0) host.focus();
      run();
    };
    this.linkButton = button({
      icon: "scroll-together",
      label: "Rolar juntos",
      command: "scrollTogether",
      size: "sm",
      class: "split-link",
      attrs: { "aria-pressed": "false" },
      onClick: act(() => host.scrollTogether()),
    });
    const uniteButton = button({
      icon: "x",
      command: "split",
      title: "Desfazer a divisão",
      size: "sm",
      onClick: act(() => host.unite()),
    });
    // Falam dos dois, e não do documento em cujo cabeçalho estão.
    const pair = el("div", { class: "split-pair" }, [this.linkButton, uniteButton]);
    this.heads = [head(null), head(pair)];
    for (const { root } of this.heads) root.addEventListener("click", () => host.focus());
    pair.addEventListener("click", (event) => event.stopPropagation());
    this.stacking.addEventListener("change", () => this.render());
    this.wireDivider();
  }

  /** Emoldura os dois, o da esquerda primeiro, com `active` em uso. */
  show(sides: readonly [Side, Side], active: DocumentView, linked: boolean): void {
    this.arrange([sides[0].view, sides[1].view]);
    sides.forEach(({ view, name }, index) => {
      const own = this.heads[index];
      if (!own) return;
      const inUse = view === active;
      if (own.root.parentElement !== view.root) view.root.prepend(own.root);
      own.name.textContent = name;
      own.root.title = view.info.path ?? `${view.info.name} (anexo)`;
      own.inUse.hidden = !inUse;
      view.root.setAttribute("aria-label", `${name}, ${inUse ? "em uso" : "ao lado"}`);
    });
    this.linkButton.classList.toggle("active", linked);
    this.linkButton.ariaPressed = String(linked);
    if (!this.shown) this.share = HALF;
    this.shown = true;
    this.render();
  }

  /** A tela volta a ser de um documento só. */
  hide(): void {
    if (!this.shown) return;
    this.shown = false;
    for (const { root } of this.heads) {
      root.parentElement?.removeAttribute("aria-label");
      root.remove();
    }
    this.divider.remove();
    this.render();
  }

  /**
   * Deixa os dois na ordem em que se veem, que é a do Tab e a do leitor de tela. Quem muda de
   * lugar na página é sempre o que ainda não aparece: ao outro, isso custaria a rolagem e o foco.
   */
  private arrange([left, right]: readonly [DocumentView, DocumentView]): void {
    const follows =
      left.root.compareDocumentPosition(right.root) & Node.DOCUMENT_POSITION_FOLLOWING;
    if (!follows) {
      const moving = right.root.checkVisibility() ? left : right;
      const reading = moving.currentReading();
      if (moving === left) right.root.before(left.root);
      else left.root.after(right.root);
      moving.continueFrom(reading);
    }
    if (left.root.nextElementSibling !== this.divider) left.root.after(this.divider);
  }

  private render(): void {
    const { divider, share, shown, stage } = this;
    const stacked = this.stacking.matches;
    stage.classList.toggle("divided", shown);
    stage.classList.toggle("stacked", shown && stacked);
    if (!shown) return;
    stage.style.setProperty("--pane-min", `${this.min}px`);
    stage.style.setProperty("--first", `${share * 100}fr`);
    stage.style.setProperty("--second", `${(1 - share) * 100}fr`);
    divider.setAttribute("aria-orientation", stacked ? "horizontal" : "vertical");
    const percent = (value: number): string => String(Math.round(value * 100));
    divider.setAttribute("aria-valuemin", percent(shareAt(0, this.room, this.min)));
    divider.setAttribute("aria-valuemax", percent(shareAt(this.room, this.room, this.min)));
    divider.setAttribute("aria-valuenow", percent(this.place / this.room));
  }

  // ── A divisória ───────────────────────────────────────────────────────────

  private get min(): number {
    return this.stacking.matches ? PANE_MIN.stacked : PANE_MIN.side;
  }

  /** O espaço que os dois repartem, em pixels. */
  private get room(): number {
    const { divider, stage } = this;
    return this.stacking.matches
      ? stage.clientHeight - divider.offsetHeight
      : stage.clientWidth - divider.offsetWidth;
  }

  /** Onde a divisória está, em pixels a partir do começo. */
  private get place(): number {
    return this.stacking.matches ? this.divider.offsetTop : this.divider.offsetLeft;
  }

  private moveTo(place: number): void {
    this.share = shareAt(place, this.room, this.min);
    this.render();
  }

  private wireDivider(): void {
    const { divider } = this;
    const along = (event: PointerEvent): number =>
      this.stacking.matches ? event.clientY : event.clientX;
    let grip: number | null = null;
    divider.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      divider.setPointerCapture(event.pointerId);
      grip = along(event) - this.place;
    });
    // Quem arrasta segue lendo: o foco fica onde estava.
    divider.addEventListener("mousedown", (event) => event.preventDefault());
    divider.addEventListener("pointermove", (event) => {
      if (grip !== null) this.moveTo(along(event) - grip);
    });
    divider.addEventListener("lostpointercapture", () => {
      grip = null;
    });
    divider.addEventListener("dblclick", () => this.moveTo(this.room / 2));
    // A janela pode ter mudado de tamanho desde a última vez.
    divider.addEventListener("focus", () => this.render());
    divider.addEventListener("keydown", (event) => {
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      const { place, room } = this;
      const [back, on] = this.stacking.matches
        ? ["ArrowUp", "ArrowDown"]
        : ["ArrowLeft", "ArrowRight"];
      const targets = new Map([
        [back, place - STEP],
        [on, place + STEP],
        ["Home", 0],
        ["End", room],
        ["Enter", room / 2],
      ]);
      const target = targets.get(event.key);
      if (target === undefined) return;
      this.moveTo(target);
      event.preventDefault();
      event.stopPropagation();
    });
  }
}

/** O cabeçalho de um lado; `pair` são os controles que valem para os dois. */
function head(pair: HTMLElement | null): Head {
  const name = el("span", { class: "split-name" });
  const inUse = el("span", { class: "split-use", text: "Em uso" });
  const root = el("div", { class: "split-head" }, [
    el("span", { class: "split-icon" }, [icon("file-pdf", 15)]),
    name,
    inUse,
    pair,
  ]);
  return { root, name, inUse };
}
