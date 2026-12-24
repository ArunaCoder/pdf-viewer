// O tema claro ou escuro da página: o das preferências ou, com "igual ao do sistema", o da
// janela, que o Windows decide.

import { changeSettings, settings, watchSettings } from "./settings";

export type Theme = "dark" | "light";

/** Onde as versões antigas guardavam o tema. */
const OLD_KEY = "violeta.theme";

const systemLight = window.matchMedia("(prefers-color-scheme: light)");
const watchers = new Set<() => void>();

/** Põe o tema na página e o mantém em dia com as preferências e com o sistema. */
export function followTheme(): void {
  render();
  watchSettings(render);
  systemLight.addEventListener("change", render);
}

export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

/** Chama `watcher` quando a página troca de tema. */
export function watchTheme(watcher: () => void): void {
  watchers.add(watcher);
}

/** Leva às preferências o tema que uma versão antiga guardou no navegador do app. */
export async function adoptOldTheme(): Promise<void> {
  const theme = localStorage.getItem(OLD_KEY);
  if (theme === null) return;
  localStorage.removeItem(OLD_KEY);
  await changeSettings({ appearance: { theme: theme === "light" ? "light" : "dark" } });
}

function render(): void {
  const { theme } = settings().appearance;
  const shown = theme === "system" ? (systemLight.matches ? "light" : "dark") : theme;
  if (document.documentElement.dataset.theme === shown) return;
  document.documentElement.dataset.theme = shown;
  for (const watcher of watchers) watcher();
}
