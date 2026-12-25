// O zoom na barra: o campo em que se digita a porcentagem e a seta dos níveis prontos.

import type { DocumentView } from "./document-view";
import { el } from "./dom";
import { formatZoom } from "./format";
import type { IconName } from "./icons";
import { button, commandEntry, showMenu } from "./ui";
import { AUTO_ZOOM_NAME } from "./view-names";
import { scaleFromText, ZOOM_PRESETS, ZOOM_RANGE } from "./zoom";

export type ZoomView = Pick<DocumentView, "focus" | "setScale" | "state" | "zoomToArea">;

export class ZoomField {
  readonly root: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly menuButton: HTMLButtonElement;

  /** `note` é onde o campo diz por que recusou; `noted`, quem precisa saber que ele disse. */
  constructor(
    private readonly view: () => ZoomView | null,
    private readonly note: HTMLElement,
    private readonly noted: () => void,
  ) {
    this.input = el("input", {
      class: "zoom-input",
      title: "Zoom",
      attrs: { type: "text", "aria-label": "Zoom", autocomplete: "off", spellcheck: "false" },
      on: {
        keydown: (event) => {
          if (event.key === "Enter") this.submit();
          else if (event.key === "Escape") this.leave(event);
        },
        input: () => this.reject(""),
        blur: () => {
          this.reject("");
          this.render();
        },
        focus: () => this.input.select(),
      },
    });
    this.menuButton = button({
      icon: "chevron-down",
      title: "Níveis de zoom",
      class: "zoom-menu",
      attrs: { "aria-haspopup": "menu", "aria-expanded": "false" },
      onClick: () => this.openMenu(),
    });
    this.root = el("div", { class: "zoom-field" }, [
      el("div", { class: "zoom-box" }, [this.input, this.menuButton]),
      note,
    ]);
  }

  private get text(): string {
    return formatZoom(this.view()?.state.scale ?? 1);
  }

  render(): void {
    const loaded = this.view()?.state.loaded === true;
    this.input.disabled = !loaded;
    this.menuButton.disabled = !loaded;
    if (document.activeElement !== this.input) this.input.value = loaded ? this.text : "";
  }

  /** Marca o campo como inválido, com o motivo; sem motivo, desfaz. */
  reject(reason: string): void {
    this.note.textContent = reason;
    this.input.setAttribute("aria-invalid", String(reason !== ""));
    this.noted();
  }

  private submit(): void {
    const view = this.view();
    if (!view) return;
    const typed = this.input.value.trim();
    // Sem ter mudado nada, o ajuste à janela continua sendo um ajuste.
    if (typed !== "" && typed !== this.text) {
      const scale = scaleFromText(typed);
      if (scale === null) {
        this.reject(ZOOM_RANGE);
        this.input.select();
        return;
      }
      view.setScale(String(scale));
    }
    view.focus();
  }

  private leave(event: KeyboardEvent): void {
    event.preventDefault();
    this.view()?.focus();
  }

  private openMenu(): void {
    const view = this.view();
    if (!view) return;
    const current = view.state.scaleValue;
    const choice = (value: string, icon?: IconName) => ({
      ...(icon ? { icon } : {}),
      checked: current === value,
      run: () => view.setScale(value),
    });
    showMenu(this.menuButton, [
      commandEntry("fitWidth", choice("page-width", "fit-width")),
      commandEntry("fitPage", choice("page-fit", "fit-page")),
      { label: AUTO_ZOOM_NAME, ...choice("auto") },
      commandEntry("actualSize", choice("page-actual")),
      { separator: true },
      ...ZOOM_PRESETS.map((scale) => ({ label: formatZoom(scale), ...choice(String(scale)) })),
      { separator: true },
      commandEntry("zoomArea", { icon: "zoom-area", run: () => void view.zoomToArea() }),
    ]);
  }
}
