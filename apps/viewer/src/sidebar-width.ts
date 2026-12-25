// A largura da barra lateral: os limites na área do documento, que com a tela dividida é só uma
// parte da janela, e a alça que a muda, por arraste e pelo teclado. É uma preferência, e vale para
// todas as abas.

import { el } from "./dom";
import { changeSettings, settings, watchSettings } from "./settings";
import { DEFAULT_SETTINGS, SIDEBAR_WIDTH } from "./settings-defaults.generated";

/** Quanto da área a barra pode tomar, igual ao de `--sidebar-fit`: o documento fica com mais. */
const SHARE = 0.4;
/** Quanto a seta muda a largura, em pixels. */
const STEP = 16;

/** A maior largura que a barra pode ter numa área de `areaWidth`. */
export function maxWidth(areaWidth: number): number {
  const { min, max } = SIDEBAR_WIDTH;
  return Math.max(min, Math.min(max, Math.floor(areaWidth * SHARE)));
}

/** `width` dentro dos limites da área, em pixels inteiros. */
export function clampWidth(width: number, areaWidth: number): number {
  return Math.round(Math.min(Math.max(width, SIDEBAR_WIDTH.min), maxWidth(areaWidth)));
}

/** Põe a largura na página e a mantém em dia com as preferências. */
export function followSidebarWidth(): void {
  const render = (): void => showWidth(settings().appearance.sidebarWidth);
  render();
  watchSettings(render);
}

function showWidth(width: number): void {
  document.documentElement.style.setProperty("--sidebar-w", `${width}px`);
}

/** A alça na borda de `sidebar`. */
export function sidebarResizer(sidebar: HTMLElement): HTMLElement {
  const handle = el("div", {
    class: "sidebar-resizer",
    title: "Arraste para mudar a largura; dois cliques voltam ao tamanho original",
    attrs: {
      role: "separator",
      tabindex: "0",
      "aria-label": "Largura do painel",
      "aria-orientation": "vertical",
      "aria-valuemin": String(SIDEBAR_WIDTH.min),
    },
  });
  const area = (): Element | null => sidebar.closest(".workspace");
  const areaWidth = (): number => area()?.clientWidth ?? window.innerWidth;
  /** O que mudou a largura foi um gesto na alça, e a coluna tem de acompanhá-lo sem deslizar. */
  const settle = (): void => {
    for (const animation of area()?.getAnimations() ?? []) animation.finish();
    showValue();
  };
  const showValue = (): void => {
    handle.setAttribute("aria-valuenow", String(sidebar.offsetWidth));
    handle.setAttribute("aria-valuemax", String(maxWidth(areaWidth())));
  };
  const choose = (width: number): void => {
    void changeSettings({ appearance: { sidebarWidth: width } });
    settle();
  };

  let drag: { from: number; width: number } | null = null;
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    handle.setPointerCapture(event.pointerId);
    drag = { from: event.clientX, width: sidebar.offsetWidth };
  });
  // Quem arrasta segue lendo: o foco fica onde estava.
  handle.addEventListener("mousedown", (event) => event.preventDefault());
  handle.addEventListener("pointermove", (event) => {
    if (!drag) return;
    showWidth(clampWidth(drag.width + event.clientX - drag.from, areaWidth()));
    settle();
  });
  handle.addEventListener("lostpointercapture", () => {
    if (drag && sidebar.offsetWidth !== drag.width) choose(sidebar.offsetWidth);
    drag = null;
  });
  handle.addEventListener("dblclick", () => choose(DEFAULT_SETTINGS.appearance.sidebarWidth));
  // Outra aba pode ter mudado a largura, e a janela, o limite.
  handle.addEventListener("focus", showValue);
  handle.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const width = sidebar.offsetWidth;
    const targets: Record<string, number> = {
      ArrowRight: width + STEP,
      ArrowLeft: width - STEP,
      Home: SIDEBAR_WIDTH.min,
      End: SIDEBAR_WIDTH.max,
    };
    const target = targets[event.key];
    if (target === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    choose(clampWidth(target, areaWidth()));
  });
  return handle;
}
