// O tema claro ou escuro da página: o das preferências ou, com "igual ao do sistema", o da
// janela, que o Windows decide.

import { changeSettings, type Settings, settings, watchSettings } from "./settings";

type Theme = "dark" | "light";

/** O nome de cada escolha de tema, no menu e nas Configurações. */
export const THEME_NAMES: Record<Settings["appearance"]["theme"], string> = {
  system: "Igual ao do Windows",
  light: "Claro",
  dark: "Escuro",
};

/** Onde as versões antigas guardavam o tema. */
const OLD_KEY = "violeta.theme";

const systemLight = window.matchMedia("(prefers-color-scheme: light)");

/** Põe o tema na página e o mantém em dia com as preferências e com o sistema. */
export function followTheme(): void {
  render();
  watchSettings(render);
  systemLight.addEventListener("change", render);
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
  const shown: Theme = theme === "system" ? (systemLight.matches ? "light" : "dark") : theme;
  document.documentElement.dataset.theme = shown;
}
