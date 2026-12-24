// A barra de anotação do documento: as ferramentas, a cor, o tamanho e a opacidade, e o
// desfazer. Ela só mostra o estado do `Annotator` e devolve os gestos a ele.

import { type AnnotationKind, COLORS, colorName, SIZES, type StyledKind } from "./annotation-style";
import type { AnnotationState, AnnotationTool, Annotator } from "./annotations";
import { el } from "./dom";
import type { IconName } from "./icons";
import { button } from "./ui";

/** Os gestos que a barra devolve. */
export type BarActions = Pick<
  Annotator,
  "close" | "insertImage" | "keepStyle" | "redo" | "remove" | "setStyle" | "undo" | "use"
>;

const TOOLS: ReadonlyArray<{ tool: AnnotationTool; label: string; icon: IconName; hint: string }> =
  [
    { tool: "select", label: "Selecionar", icon: "cursor", hint: "Selecionar, mover e apagar" },
    { tool: "highlight", label: "Realçar", icon: "highlighter", hint: "Realçar o texto" },
    { tool: "text", label: "Texto", icon: "text", hint: "Escrever na página" },
    { tool: "drawing", label: "Desenhar", icon: "pencil", hint: "Desenhar à mão livre" },
  ];

/** O que se apaga, no nome do botão. */
const NAMES: Record<AnnotationKind, string> = {
  highlight: "realce",
  text: "texto",
  drawing: "desenho",
  image: "imagem",
};

export class AnnotationBar {
  readonly root: HTMLElement;
  private readonly tools: Map<AnnotationTool, HTMLButtonElement>;
  private readonly image: HTMLButtonElement;
  private readonly colors = el("div", {
    class: "swatches",
    attrs: { role: "group", "aria-label": "Cor" },
  });
  private readonly otherColor = el("input", {
    class: "swatch-other",
    title: "Outra cor",
    attrs: { type: "color", "aria-label": "Outra cor" },
  });
  private readonly size: Slider;
  private readonly opacity: Slider;
  private readonly hint = el("span", { class: "annotation-hint" });
  private readonly undoButton: HTMLButtonElement;
  private readonly redoButton: HTMLButtonElement;
  private readonly removeButton: HTMLButtonElement;
  /** De que ferramenta são as cores montadas. */
  private palette: StyledKind | null = null;

  constructor(private readonly actions: BarActions) {
    this.tools = new Map(
      TOOLS.map(({ tool, label, icon, hint }) => [
        tool,
        button({
          label,
          icon,
          class: "annotation-tool",
          attrs: { title: hint, "aria-label": label, "aria-pressed": "false" },
          onClick: () => void this.actions.use(tool),
        }),
      ]),
    );
    this.image = button({
      label: "Imagem",
      icon: "image",
      class: "annotation-tool",
      attrs: { title: "Inserir uma imagem do computador", "aria-label": "Inserir imagem" },
      onClick: () => this.actions.insertImage(),
    });
    this.size = new Slider("Tamanho", (size) => this.actions.setStyle({ size }));
    this.opacity = new Slider("Opacidade", (percent) =>
      this.actions.setStyle({ opacity: percent / 100 }),
    );
    this.otherColor.addEventListener("input", () =>
      this.actions.setStyle({ color: this.otherColor.value }),
    );
    this.undoButton = button({
      icon: "undo",
      command: "undo",
      onClick: () => void this.actions.undo(),
    });
    this.redoButton = button({
      icon: "redo",
      command: "redo",
      onClick: () => void this.actions.redo(),
    });
    this.removeButton = button({
      icon: "trash",
      title: "Apagar",
      onClick: () => this.actions.remove(),
    });
    const row = el("div", { class: "annotation-row" }, [
      el(
        "div",
        { class: "annotation-group", attrs: { role: "group", "aria-label": "Ferramentas" } },
        [...this.tools.values(), this.image],
      ),
      el("div", { class: "annotation-group annotation-style" }, [
        this.colors,
        this.size.root,
        this.opacity.root,
        this.hint,
      ]),
      el("div", { class: "annotation-group annotation-end" }, [
        this.undoButton,
        this.redoButton,
        this.removeButton,
        el("span", { class: "divider" }),
        button({
          icon: "x",
          title: "Fechar a barra de anotação",
          attrs: { "aria-keyshortcuts": "Escape" },
          onClick: () => this.actions.close(),
        }),
      ]),
    ]);
    this.root = el(
      "section",
      { class: "annotation-bar", attrs: { role: "toolbar", "aria-label": "Anotar" } },
      [row],
    );
    // O clique muda a cor de quem está escrevendo sem tirar dele o foco, que terminaria o texto.
    this.root.addEventListener("mousedown", (event) => {
      if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
    });
    // Enquanto a cor ou a régua se movem, vale o que está à vista; guardado, só no fim.
    this.root.addEventListener("change", () => this.actions.keepStyle());
    this.root.hidden = true;
  }

  /** Leva o teclado à ferramenta em uso. */
  focus(): void {
    const active = [...this.tools.values()].find((node) => node.ariaPressed === "true");
    active?.focus();
  }

  /** Relê o estado. `textless`: o documento é digitalizado, e realçar nele é à mão livre. */
  render(state: AnnotationState, { textless }: { textless: boolean }): void {
    this.root.hidden = state.tool === null;
    if (this.root.hidden) return;
    for (const [tool, node] of this.tools) {
      const active = tool === state.tool;
      node.classList.toggle("active", active);
      node.ariaPressed = String(active);
    }
    this.root.ariaBusy = String(state.switching || state.inserting);
    this.image.disabled = state.inserting;
    this.enable(this.undoButton, state.canUndo);
    this.enable(this.redoButton, state.canRedo);
    this.enable(this.removeButton, state.selected !== null);
    const name = state.selected
      ? `Apagar ${NAMES[state.selected]}`
      : "Apagar o que estiver selecionado";
    this.removeButton.title = `${name} (Delete)`;
    this.removeButton.setAttribute("aria-label", name);
    this.renderStyle(state, textless);
  }

  /** O botão que se desliga com o foco o devolve à ferramenta: ele não pode se perder. */
  private enable(node: HTMLButtonElement, enabled: boolean): void {
    if (!enabled && node === document.activeElement) this.focus();
    node.disabled = !enabled;
  }

  private renderStyle(
    { styled, style, selected, freeHighlight }: AnnotationState,
    textless: boolean,
  ): void {
    this.colors.hidden = styled === null;
    this.hint.hidden = styled !== null;
    this.hint.textContent = selected
      ? "Arraste ou use as setas para mover; Delete apaga."
      : "Clique numa anotação para mover, mudar ou apagar.";
    if (styled === null) {
      this.size.root.hidden = true;
      this.opacity.root.hidden = true;
      return;
    }
    if (this.palette !== styled) this.buildPalette(styled);
    const named = colorName(styled, style.color);
    for (const node of this.colors.querySelectorAll<HTMLElement>(".swatch")) {
      node.ariaPressed = String(node.dataset.color === style.color.toLowerCase());
    }
    this.otherColor.value = style.color;
    this.otherColor.classList.toggle("active", named === null);
    // O realce de um texto tem a altura dele; a espessura é a do que se risca à mão livre.
    const thick = styled !== "highlight" || (selected ? freeHighlight : textless);
    this.size.render(SIZES[styled], thick ? style.size : null, (size) => String(Math.round(size)));
    this.opacity.render(
      { min: 10, max: 100, name: "Opacidade" },
      styled === "drawing" ? style.opacity * 100 : null,
      (percent) => `${Math.round(percent)}%`,
    );
  }

  private buildPalette(kind: StyledKind): void {
    this.palette = kind;
    this.colors.replaceChildren(
      ...COLORS[kind].map(({ name, value }) => {
        const node = el("button", {
          class: "swatch",
          title: name,
          dataset: { color: value },
          attrs: { type: "button", "aria-label": name, "aria-pressed": "false" },
          on: {
            click: () => {
              this.actions.setStyle({ color: value });
              this.actions.keepStyle();
            },
          },
        });
        node.style.setProperty("--swatch", value);
        return node;
      }),
      this.otherColor,
    );
  }
}

/** Uma medida com o nome e o valor à vista. */
class Slider {
  readonly root: HTMLElement;
  private readonly name = el("span", { class: "slider-name" });
  private readonly value = el("output", { class: "slider-value" });
  private readonly input = el("input", { attrs: { type: "range", step: "1" } });

  constructor(name: string, change: (value: number) => void) {
    this.name.textContent = name;
    this.root = el("label", { class: "slider" }, [this.name, this.input, this.value]);
    this.input.addEventListener("input", () => change(this.input.valueAsNumber));
  }

  /** `null` a tira da barra. */
  render(
    limits: { min: number; max: number; name: string },
    value: number | null,
    text: (value: number) => string,
  ): void {
    this.root.hidden = value === null;
    if (value === null) return;
    this.name.textContent = limits.name;
    this.input.min = String(limits.min);
    this.input.max = String(limits.max);
    this.input.value = String(value);
    this.input.setAttribute("aria-valuetext", text(value));
    this.value.textContent = text(value);
  }
}
