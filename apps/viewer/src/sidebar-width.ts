// A largura da barra lateral: os limites, a escolha guardada e a alça que a muda, por arraste e
// pelo teclado. A largura é uma só para todas as abas.

import { el } from "./dom";

const KEY = "violeta.sidebar-width";
const MIN = 200;
const MAX = 420;
/** Quanto da janela a barra pode tomar, igual ao de `--sidebar-fit`: o documento fica com mais. */
const SHARE = 0.4;
/** Quanto a seta muda a largura, em pixels. */
const STEP = 16;

/** A maior largura que a barra pode ter numa janela de `windowWidth`. */
export function maxWidth(windowWidth: number): number {
  return Math.max(MIN, Math.min(MAX, Math.floor(windowWidth * SHARE)));
}

/** `width` dentro dos limites da janela, em pixels inteiros. */
export function clampWidth(width: number, windowWidth: number): number {
  return Math.round(Math.min(Math.max(width, MIN), maxWidth(windowWidth)));
}

/** A largura que a pessoa escolheu; `null` quando vale a do tema. */
export function storedSidebarWidth(): number | null {
  try {
    const width = Number.parseInt(localStorage.getItem(KEY) ?? "", 10);
    return Number.isNaN(width) ? null : Math.min(Math.max(width, MIN), MAX);
  } catch {
    return null;
  }
}

function storeSidebarWidth(width: number | null): void {
  try {
    if (width === null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, String(width));
  } catch {
    // Sem armazenamento, a largura vale só para esta sessão.
  }
}

export function applySidebarWidth(width: number | null): void {
  const { style } = document.documentElement;
  if (width === null) style.removeProperty("--sidebar-w");
  else style.setProperty("--sidebar-w", `${width}px`);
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
      "aria-valuemin": String(MIN),
    },
  });
  const showValue = (): void => {
    handle.setAttribute("aria-valuenow", String(sidebar.offsetWidth));
    handle.setAttribute("aria-valuemax", String(maxWidth(window.innerWidth)));
  };
  const resize = (width: number | null): void => {
    applySidebarWidth(width);
    // A coluna da barra desliza ao abrir e ao fechar; aqui ela tem de acompanhar o gesto.
    const area = sidebar.closest(".workspace");
    for (const animation of area?.getAnimations() ?? []) animation.finish();
    showValue();
  };
  const choose = (width: number | null): void => {
    const chosen = width === null ? null : clampWidth(width, window.innerWidth);
    resize(chosen);
    storeSidebarWidth(chosen);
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
    resize(clampWidth(drag.width + event.clientX - drag.from, window.innerWidth));
  });
  handle.addEventListener("lostpointercapture", () => {
    if (drag && sidebar.offsetWidth !== drag.width) storeSidebarWidth(sidebar.offsetWidth);
    drag = null;
  });
  handle.addEventListener("dblclick", () => choose(null));
  // Outra aba pode ter mudado a largura, e a janela, o limite.
  handle.addEventListener("focus", showValue);
  handle.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const width = sidebar.offsetWidth;
    const targets: Record<string, number> = {
      ArrowRight: width + STEP,
      ArrowLeft: width - STEP,
      Home: MIN,
      End: MAX,
    };
    const target = targets[event.key];
    if (target === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    choose(target);
  });
  return handle;
}
