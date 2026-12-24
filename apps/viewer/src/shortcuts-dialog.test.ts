import { describe, expect, it } from "vitest";

import { COMMANDS } from "./commands";
import { SHORTCUT_GROUPS } from "./shortcuts-dialog";

describe("lista de atalhos", () => {
  it("mostra todos os comandos, cada um num grupo só", () => {
    const listed = SHORTCUT_GROUPS.flatMap(([, commands]) => commands);
    expect([...listed].sort()).toEqual(Object.keys(COMMANDS).sort());
  });
});
