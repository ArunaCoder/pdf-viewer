// As áreas da janela, que o F6 percorre na ordem da página: com a tela dividida, passa por tudo o
// que é de um documento antes de ir ao outro. O painel que ainda desliza para fora não conta: o
// foco se perderia com ele.

const AREAS = [
  ".tabs",
  ".toolbar",
  ".split-pair",
  ".sidebar-open .sidebar-root",
  ".notice",
  ".annotation-bar",
  ".viewer-container",
  ".drawer-open .drawer",
  ".welcome",
].join(",");

const FOCUSABLE = [
  "a[href]",
  "button:not(:disabled)",
  "input:not(:disabled)",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function isShown(node: HTMLElement): boolean {
  return node.checkVisibility({ visibilityProperty: true });
}

/** Onde o foco entra na área: o item marcado dela, ou o primeiro que o aceita. */
function entryOf(area: HTMLElement): HTMLElement | null {
  if (area.matches(FOCUSABLE)) return area;
  const nodes = [...area.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(isShown);
  return nodes.find((node) => node.getAttribute("aria-selected") === "true") ?? nodes[0] ?? null;
}

/** Leva o foco à próxima área visível da janela, ou à anterior, dando a volta nas pontas. */
export function focusNextArea(root: HTMLElement, delta: 1 | -1): void {
  const areas = [
    ...root.querySelectorAll<HTMLElement>(AREAS),
    // Os avisos ficam fora da raiz, à frente de tudo.
    ...document.querySelectorAll<HTMLElement>(".toast-stack"),
  ].filter((area) => isShown(area) && entryOf(area) !== null);
  if (areas.length === 0) return;
  const current = areas.findIndex((area) => area.contains(document.activeElement));
  const start = current < 0 ? (delta > 0 ? -1 : 0) : current;
  const next = areas[(start + delta + areas.length) % areas.length];
  if (next) entryOf(next)?.focus();
}
