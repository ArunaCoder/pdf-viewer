import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  ariaShortcut,
  BLOCKED_KEYS,
  COMMANDS,
  type CommandId,
  comboText,
  commandName,
  commandOf,
  shortcutText,
} from "./commands";

const ids = Object.keys(COMMANDS) as CommandId[];

describe("tabela de comandos", () => {
  it("nenhuma combinação aciona dois comandos", () => {
    const combos = ids.flatMap((id) => [...COMMANDS[id].keys]);
    expect(new Set(combos).size).toBe(combos.length);
    expect(combos.filter((combo) => BLOCKED_KEYS.has(combo))).toEqual([]);
  });

  it("acha o comando por qualquer uma das teclas dele", () => {
    expect(commandOf("ctrl+s")).toBe("save");
    expect(commandOf("ctrl+shift+s")).toBe("saveCopy");
    expect(commandOf("ctrl+f4")).toBe("closeTab");
    expect(commandOf("ctrl+0")).toBe("fitPage");
    expect(commandOf("ctrl+2")).toBe("fitWidth");
    expect(commandOf("ctrl+3")).toBeUndefined();
  });

  it("escreve a combinação como a pessoa a lê no teclado", () => {
    expect(comboText("ctrl+shift+a")).toBe("Ctrl+Shift+A");
    expect(comboText("alt+arrowleft")).toBe("Alt+←");
    expect(comboText("ctrl++")).toBe("Ctrl +");
    expect(comboText("ctrl+-")).toBe("Ctrl −");
    expect(comboText("ctrl+pagedown")).toBe("Ctrl+PageDown");
    expect(comboText("f11")).toBe("F11");
  });

  it("dá ao leitor de tela os nomes de tecla que a especificação fixa", () => {
    expect(ariaShortcut("attachments")).toBe("Control+Shift+A");
    expect(ariaShortcut("back")).toBe("Alt+ArrowLeft");
    expect(ariaShortcut("zoomIn")).toBe("Control+Plus");
  });

  it("tira as reticências do nome do botão", () => {
    expect(commandName("open")).toBe("Abrir PDF");
    expect(commandName("rotateLeft")).toBe("Girar à esquerda");
  });

  it("o README lista o atalho de todos os comandos", () => {
    const readme = readFileSync("../../README.md", "utf8");
    const missing = ids.map(shortcutText).filter((shortcut) => !readme.includes(`\`${shortcut}\``));
    expect(missing).toEqual([]);
  });
});
