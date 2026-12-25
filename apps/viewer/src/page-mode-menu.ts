// "Modo de página": como as páginas aparecem — a rolagem, quantas lado a lado, viradas para que
// lado e uma de cada vez, em apresentação. O que se faz com o arquivo fica em "Mais opções".

import type { DocumentView } from "./document-view";
import type { IconName } from "./icons";
import { viewerLib } from "./pdfjs";
import { commandEntry, type MenuEntry } from "./ui";
import { SCROLL_NAMES, SPREAD_NAMES } from "./view-names";

export type PageModeView = Pick<
  DocumentView,
  "rotate" | "setScrollMode" | "setSpreadMode" | "state"
>;

interface Mode {
  mode: number;
  label: string;
  icon: IconName;
}

const { ScrollMode, SpreadMode } = viewerLib;

const SCROLLS: readonly Mode[] = [
  { mode: ScrollMode.VERTICAL, label: SCROLL_NAMES.vertical, icon: "pages-vertical" },
  { mode: ScrollMode.HORIZONTAL, label: SCROLL_NAMES.horizontal, icon: "pages-horizontal" },
  { mode: ScrollMode.WRAPPED, label: SCROLL_NAMES.wrapped, icon: "pages-grid" },
  { mode: ScrollMode.PAGE, label: SCROLL_NAMES.page, icon: "pages-one" },
];

const SPREADS: readonly Mode[] = [
  { mode: SpreadMode.NONE, label: SPREAD_NAMES.none, icon: "spread-none" },
  { mode: SpreadMode.ODD, label: SPREAD_NAMES.odd, icon: "spread-odd" },
  { mode: SpreadMode.EVEN, label: SPREAD_NAMES.even, icon: "spread-even" },
];

/** O desenho do modo em uso: o das páginas lado a lado, se há, ou o da rolagem. */
export function pageModeIcon({ scrollMode, spreadMode }: PageModeView["state"]): IconName {
  const spread = SPREADS.find(({ mode }) => mode === spreadMode && mode !== SpreadMode.NONE);
  const scroll = SCROLLS.find(({ mode }) => mode === scrollMode);
  return (spread ?? scroll)?.icon ?? "pages-vertical";
}

export function pageModeEntries(view: PageModeView, present: () => void): MenuEntry[] {
  const { state } = view;
  return [
    { heading: "Rolagem" },
    ...SCROLLS.map(({ mode, label, icon }) => ({
      label,
      icon,
      checked: state.scrollMode === mode,
      run: () => view.setScrollMode(mode),
    })),
    { separator: true },
    { heading: "Páginas lado a lado" },
    ...SPREADS.map(({ mode, label, icon }) => ({
      label,
      icon,
      checked: state.spreadMode === mode,
      run: () => view.setSpreadMode(mode),
    })),
    { separator: true },
    commandEntry("rotateRight", { icon: "rotate-cw", run: () => view.rotate(90) }),
    commandEntry("rotateLeft", { icon: "rotate-ccw", run: () => view.rotate(-90) }),
    { separator: true },
    commandEntry("presentation", { icon: "presentation", run: present }),
  ];
}
