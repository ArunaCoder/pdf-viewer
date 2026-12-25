// O que cada tecla faz durante a apresentação. As de sempre — setas, espaço, Page Down —, as do
// controle remoto de mesa, que é um teclado, e as de sair.

import { COMMANDS } from "./commands";

export type PresentationAction = "first" | "last" | "leave" | "next" | "previous";

const KEYS: Record<PresentationAction, readonly string[]> = {
  next: ["arrowright", "arrowdown", "enter", ...COMMANDS.pageDown.keys, ...COMMANDS.nextPage.keys],
  previous: [
    "arrowleft",
    "arrowup",
    "backspace",
    ...COMMANDS.pageUp.keys,
    ...COMMANDS.previousPage.keys,
  ],
  first: COMMANDS.firstPage.keys,
  last: COMMANDS.lastPage.keys,
  leave: ["escape", ...COMMANDS.fullscreen.keys, ...COMMANDS.presentation.keys],
};

const BY_COMBO = new Map<string, PresentationAction>(
  (Object.keys(KEYS) as PresentationAction[]).flatMap((action) =>
    KEYS[action].map((combo): [string, PresentationAction] => [combo, action]),
  ),
);

/** O que `combo` faz na apresentação, se faz alguma coisa. */
export function presentationAction(combo: string): PresentationAction | undefined {
  return BY_COMBO.get(combo);
}
