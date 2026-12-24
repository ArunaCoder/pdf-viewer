// As áreas da janela, na ordem em que o F6 passa por elas.

const AREAS = [
  ".tabs",
  ".toolbar",
  ".sidebar",
  ".notice",
  ".annotation-bar",
  ".viewer-container",
  ".drawer",
  ".welcome",
];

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
    ...AREAS.flatMap((selector) => [...root.querySelectorAll<HTMLElement>(selector)]),
    // Os avisos ficam fora da raiz, à frente de tudo.
    ...document.querySelectorAll<HTMLElement>(".toast-stack"),
  ].filter((area) => isShown(area) && entryOf(area) !== null);
  if (areas.length === 0) return;
  const current = areas.findIndex((area) => area.contains(document.activeElement));
  const start = current < 0 ? (delta > 0 ? -1 : 0) : current;
  const next = areas[(start + delta + areas.length) % areas.length];
  if (next) entryOf(next)?.focus();
}
