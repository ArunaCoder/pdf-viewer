import { describe, expect, it } from "vitest";

import { type PresentationAction, presentationAction } from "./presentation-keys";

const ACTIONS: Record<PresentationAction, string[]> = {
  next: ["arrowright", "arrowdown", "space", "enter", "pagedown", "n"],
  previous: ["arrowleft", "arrowup", "shift+space", "backspace", "pageup", "p"],
  first: ["home"],
  last: ["end"],
  leave: ["escape", "f11", "ctrl+l"],
};

describe("teclas da apresentação", () => {
  it("as de passar slides, as do controle remoto e as de sair", () => {
    for (const [action, combos] of Object.entries(ACTIONS)) {
      expect(combos.map(presentationAction), action).toEqual(combos.map(() => action));
    }
  });

  it("as outras não fazem nada", () => {
    expect(["ctrl+w", "f5", "a", "ctrl+arrowright"].map(presentationAction)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});
