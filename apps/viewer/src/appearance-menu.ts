// "Aparência": as cores do app e as da página, num menu só.

import type { DocumentView } from "./document-view";
import { changeSettings, type Settings, settings } from "./settings";
import { THEME_NAMES } from "./theme";
import { commandEntry, type MenuEntry } from "./ui";

type ThemeChoice = Settings["appearance"]["theme"];

/** `view` é a aba à frente, de que são as cores da página; `null` sem documento. */
export function appearanceEntries(
  view: Pick<DocumentView, "setNightMode" | "state"> | null,
): MenuEntry[] {
  const chosen = settings().appearance.theme;
  return [
    { heading: "Tema" },
    ...(Object.keys(THEME_NAMES) as ThemeChoice[]).map((theme) => ({
      label: THEME_NAMES[theme],
      checked: theme === chosen,
      run: () => void changeSettings({ appearance: { theme } }),
    })),
    { separator: true },
    { heading: "Página" },
    commandEntry("nightMode", {
      icon: "moon",
      kind: "toggle",
      disabled: !view?.state.loaded,
      checked: view?.state.nightMode === true,
      run: () => view?.setNightMode(!view.state.nightMode),
    }),
  ];
}
