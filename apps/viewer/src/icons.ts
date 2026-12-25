// Ícones de traço em grade 24×24, desenhados como SVG pelo DOM (sem `innerHTML`). A cor é
// `currentColor`: o ícone herda a do botão, e o tema muda os dois juntos.

const SVG_NS = "http://www.w3.org/2000/svg";

type Shape =
  | { d: string }
  | { circle: [number, number, number] }
  | { rect: [number, number, number, number, number] };

const ICONS = {
  sidebar: [{ rect: [3, 4, 18, 16, 2.5] }, { d: "M9 4v16" }],
  "chevron-left": [{ d: "m15 18-6-6 6-6" }],
  "chevron-right": [{ d: "m9 18 6-6-6-6" }],
  "chevron-down": [{ d: "m6 9 6 6 6-6" }],
  "chevron-up": [{ d: "m18 15-6-6-6 6" }],
  "list-search": [
    { d: "M3 6h18M3 12h7M3 18h7" },
    { circle: [16.5, 15.5, 3.5] },
    { d: "m21 20-2-2" },
  ],
  sort: [{ d: "M4 7h10M4 12h7M4 17h4M18 6v12m-3-3 3 3 3-3" }],
  "expand-all": [{ d: "m7 15 5 5 5-5M7 9l5-5 5 5" }],
  "collapse-all": [{ d: "m7 20 5-5 5 5M7 4l5 5 5-5" }],
  "arrow-left": [{ d: "M19 12H5m6 6-6-6 6-6" }],
  "arrow-right": [{ d: "M5 12h14m-6 6 6-6-6-6" }],
  "page-first": [{ d: "m17 18-6-6 6-6" }, { d: "M7 6v12" }],
  "page-last": [{ d: "m7 18 6-6-6-6" }, { d: "M17 6v12" }],
  plus: [{ d: "M12 5v14M5 12h14" }],
  minus: [{ d: "M5 12h14" }],
  x: [{ d: "M18 6 6 18M6 6l12 12" }],
  "rotate-ccw": [{ d: "M3 12a9 9 0 1 0 3-6.7L3 8" }, { d: "M3 3v5h5" }],
  "rotate-cw": [{ d: "M21 12a9 9 0 1 1-3-6.7L21 8" }, { d: "M21 3v5h-5" }],
  search: [{ circle: [11, 11, 7] }, { d: "m20 20-3.5-3.5" }],
  paperclip: [
    {
      d: "m21.4 11.6-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5",
    },
  ],
  more: [{ circle: [5, 12, 1.2] }, { circle: [12, 12, 1.2] }, { circle: [19, 12, 1.2] }],
  "folder-open": [
    {
      d: "M6 14 7.5 11.1A2 2 0 0 1 9.3 10H20a2 2 0 0 1 1.9 2.5l-1.5 6A2 2 0 0 1 18.4 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.7.9l.8 1.2a2 2 0 0 0 1.7.9H18a2 2 0 0 1 2 2v2",
    },
  ],
  file: [{ d: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" }, { d: "M14 2v6h6" }],
  "file-text": [
    { d: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" },
    { d: "M14 2v6h6M8 13h8M8 17h6" },
  ],
  "file-pdf": [
    { d: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" },
    { d: "M14 2v6h6" },
    {
      d: "M7 17v-4.4h1.1a1.35 1.35 0 0 1 0 2.7H7M11 12.6V17h.8a2.2 2.2 0 0 0 0-4.4zM15.6 17v-4.4h2M15.6 14.9h1.6",
    },
  ],
  image: [
    { rect: [3, 3, 18, 18, 2.5] },
    { circle: [9, 9, 2] },
    { d: "m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" },
  ],
  archive: [
    { rect: [2, 3, 20, 5, 1.5] },
    { d: "M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8M10 12h4" },
  ],
  download: [{ d: "M12 3v12m-5-5 5 5 5-5M5 21h14" }],
  save: [
    { d: "M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" },
    { d: "M17 21v-8H7v8M7 3v5h8" },
  ],
  signature: [
    { d: "M3 17c3-9 6-13 8-12s-1 8-4 11 4 2 6-2c1-2 2 0 2 1s2 1 5 0" },
    { d: "M3 21h18" },
  ],
  external: [{ d: "M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" }],
  eye: [{ d: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" }, { circle: [12, 12, 3] }],
  "shield-check": [{ d: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" }, { d: "m9 12 2 2 4-4" }],
  "shield-alert": [
    { d: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" },
    { d: "M12 8v4M12 16h.01" },
  ],
  shield: [{ d: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" }],
  settings: [
    {
      d: "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z",
    },
    { circle: [12, 12, 3] },
  ],
  keyboard: [
    { rect: [2, 5, 20, 14, 2.5] },
    { d: "M6 9h.01M10 9h.01M14 9h.01M18 9h.01M8 12.5h.01M12 12.5h.01M16 12.5h.01M8 16h8" },
  ],
  sun: [
    { circle: [12, 12, 4] },
    {
      d: "M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
    },
  ],
  moon: [{ d: "M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" }],
  maximize: [
    {
      d: "M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3",
    },
  ],
  minimize: [
    {
      d: "M8 3v3a2 2 0 0 1-2 2H3M21 8h-3a2 2 0 0 1-2-2V3M3 16h3a2 2 0 0 1 2 2v3M16 21v-3a2 2 0 0 1 2-2h3",
    },
  ],
  info: [{ circle: [12, 12, 9.5] }, { d: "M12 16v-4M12 8h.01" }],
  lock: [{ rect: [4, 11, 16, 10, 2] }, { d: "M8 11V7a4 4 0 0 1 8 0v4" }],
  alert: [
    { d: "M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" },
    { d: "M12 9v4M12 17h.01" },
  ],
  check: [{ d: "M20 6 9 17l-5-5" }],
  layers: [{ rect: [4, 3, 16, 7, 1.5] }, { rect: [4, 14, 16, 7, 1.5] }],
  list: [{ d: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" }],
  copy: [
    { rect: [9, 9, 12, 12, 2] },
    { d: "M5 15H4a1 1 0 0 1-1-1V5a2 2 0 0 1 2-2h9a1 1 0 0 1 1 1v1" },
  ],
  clock: [{ circle: [12, 12, 9.5] }, { d: "M12 7v5l3 2" }],
  trash: [
    {
      d: "M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6",
    },
  ],
  "fit-width": [{ d: "M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4" }],
  "fit-page": [{ rect: [5, 3, 14, 18, 2] }, { d: "M9 8h6M9 12h6" }],
  "zoom-area": [
    { d: "M4 8V5a1 1 0 0 1 1-1h3M12 4h3M19 8V5a1 1 0 0 0-1-1M4 12v3M8 19H5a1 1 0 0 1-1-1" },
    { circle: [15.5, 15.5, 4] },
    { d: "m21 21-2.6-2.6" },
  ],
  "copy-region": [
    { d: "M3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3" },
    { rect: [12, 12, 9, 9, 1.5] },
  ],
  // Como as páginas se dispõem: a folha inteira é a que se lê; o traço, a direção.
  "pages-vertical": [{ rect: [6, 2.5, 12, 9, 1.5] }, { rect: [6, 14.5, 12, 7, 1.5] }],
  "pages-horizontal": [{ rect: [2.5, 6, 9, 12, 1.5] }, { rect: [14.5, 6, 7, 12, 1.5] }],
  "pages-grid": [
    { rect: [3.5, 3, 7, 8, 1.5] },
    { rect: [13.5, 3, 7, 8, 1.5] },
    { rect: [3.5, 13.5, 7, 8, 1.5] },
    { rect: [13.5, 13.5, 7, 8, 1.5] },
  ],
  "pages-one": [{ rect: [7, 4, 10, 16, 1.5] }, { d: "m3.5 10-2 2 2 2M20.5 10l2 2-2 2" }],
  "spread-none": [{ rect: [6, 3, 12, 18, 1.5] }, { d: "M12 9.5 10.5 10.5M12 9.5v5" }],
  "spread-odd": [
    { rect: [2, 5, 9.5, 14, 1.5] },
    { rect: [12.5, 5, 9.5, 14, 1.5] },
    { d: "M7 9.5 5.7 10.4M7 9.5v5M15.6 10.6c0-1.6 3-1.6 3 .1 0 1.3-3 2.2-3 3.8h3.2" },
  ],
  "spread-even": [
    {
      d: "M2 8.5v-2A1.5 1.5 0 0 1 3.5 5h2M2 11.5v1M2 15.5v2A1.5 1.5 0 0 0 3.5 19h2M8.5 5H10M8.5 19H10",
    },
    { rect: [12.5, 5, 9.5, 14, 1.5] },
    { d: "m17.5 9.5-1.3.9M17.5 9.5v5" },
  ],
  split: [{ rect: [2.5, 4, 8, 16, 1.5] }, { rect: [13.5, 4, 8, 16, 1.5] }],
  "scroll-together": [{ d: "M7 4v16M4 7l3-3 3 3M4 17l3 3 3-3M17 4v16M14 7l3-3 3 3M14 17l3 3 3-3" }],
  presentation: [
    { rect: [2.5, 3.5, 19, 13, 1.5] },
    { d: "M12 16.5v2M8 21l4-2.5 4 2.5M10.5 7.5l4 2.5-4 2.5z" },
  ],
  "arrow-up-right": [{ d: "M7 17 17 7M8 7h9v9" }],
  hand: [
    {
      d: "M18 11V6a2 2 0 0 0-4 0M14 10V4a2 2 0 0 0-4 0v2M10 10.5V6a2 2 0 0 0-4 0v8M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-6-2.3l-3.6-3.6a2 2 0 0 1 2.8-2.9L7 15",
    },
  ],
  "text-cursor": [
    {
      d: "M17 22h-1a4 4 0 0 1-4-4V6a4 4 0 0 1 4-4h1M7 22h1a4 4 0 0 0 4-4M7 2h1a4 4 0 0 1 4 4M9 12h6",
    },
  ],
  appearance: [{ circle: [12, 12, 9] }, { d: "M12 3v18M12 7.5l6 3M12 12l7 3.5M12 16.5l4 2" }],
  cursor: [
    {
      d: "M4 4.7a.5.5 0 0 1 .7-.7l16 6.5a.5.5 0 0 1-.1.95l-6.1 1.6a2 2 0 0 0-1.4 1.4l-1.6 6.1a.5.5 0 0 1-.95.1z",
    },
  ],
  highlighter: [
    { d: "m9 11-6 6v3h9l3-3" },
    { d: "m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" },
  ],
  text: [{ d: "M4 7V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v2M12 4v16M9 20h6" }],
  pencil: [
    {
      d: "M21.2 6.8a2.8 2.8 0 0 0-4-4L3.8 16.2a2 2 0 0 0-.5.8L2 21.4a.5.5 0 0 0 .6.6L7 20.7a2 2 0 0 0 .8-.5z",
    },
    { d: "m15 5 4 4" },
  ],
  undo: [{ d: "M9 14 4 9l5-5" }, { d: "M4 9h10.5a5.5 5.5 0 0 1 0 11H11" }],
  redo: [{ d: "m15 14 5-5-5-5" }, { d: "M20 9H9.5a5.5 5.5 0 0 0 0 11H13" }],
  comment: [{ d: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" }],
  bookmark: [{ d: "m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" }],
  filter: [{ d: "M22 3H2l8 9.5V19l4 2v-8.5z" }],
  sparkle: [{ d: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" }],
  printer: [
    { d: "M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" },
    { rect: [6, 14, 12, 8, 1] },
  ],
  scissors: [
    { circle: [6, 6, 3] },
    { circle: [6, 18, 3] },
    { d: "M8.1 8.1 12 12M20 4 8.1 15.9M14.8 14.8 20 20" },
  ],
  merge: [{ d: "m8 6 4-4 4 4M12 2v10.3a4 4 0 0 1-1.2 2.9L4 22M20 22l-5-5" }],
  grip: [
    { circle: [9, 6, 0.8] },
    { circle: [15, 6, 0.8] },
    { circle: [9, 12, 0.8] },
    { circle: [15, 12, 0.8] },
    { circle: [9, 18, 0.8] },
    { circle: [15, 18, 0.8] },
  ],
} satisfies Record<string, readonly Shape[]>;

export type IconName = keyof typeof ICONS;

/** O ícone `name`, no tamanho `size` (px). */
export function icon(name: IconName, size = 18): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.9");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("icon");
  for (const shape of ICONS[name] as readonly Shape[]) {
    svg.appendChild(draw(shape));
  }
  return svg;
}

function draw(shape: Shape): SVGElement {
  if ("d" in shape) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", shape.d);
    return path;
  }
  if ("circle" in shape) {
    const [cx, cy, r] = shape.circle;
    const circle = document.createElementNS(SVG_NS, "circle");
    circle.setAttribute("cx", String(cx));
    circle.setAttribute("cy", String(cy));
    circle.setAttribute("r", String(r));
    return circle;
  }
  const [x, y, width, height, rx] = shape.rect;
  const rect = document.createElementNS(SVG_NS, "rect");
  rect.setAttribute("x", String(x));
  rect.setAttribute("y", String(y));
  rect.setAttribute("width", String(width));
  rect.setAttribute("height", String(height));
  rect.setAttribute("rx", String(rx));
  return rect;
}
