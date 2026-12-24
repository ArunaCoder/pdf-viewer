// Temporário: por que o cursor pula para o começo depois do "á" digitado, no Windows.
import type { Page } from "@playwright/test";

import { expect, test } from "./app";
import { textPdf } from "./pdf";

const TEXT = "Cláusula de garantia";

function watchTyping(): void {
  const log: string[] = [];
  Object.assign(window, { typing: log });
  const note = (what: string): void => {
    const field = document.activeElement;
    const state =
      field instanceof HTMLInputElement
        ? `“${field.value}” ${field.selectionStart}-${field.selectionEnd}`
        : (field?.className ?? "nada");
    log.push(`${Math.round(performance.now())} ${what} ${state}`);
  };
  for (const type of ["keydown", "beforeinput", "input", "focusin", "focusout", "selectionchange", "compositionstart", "compositionend", "select"]) {
    document.addEventListener(type, (event) => {
      const key = event instanceof KeyboardEvent ? event.key : event instanceof InputEvent ? `${event.inputType}:${event.data}` : "";
      note(`${type} ${key}`);
    }, true);
  }
  document.addEventListener("focusin", (event) => {
    if (event.target instanceof HTMLInputElement) requestAnimationFrame(() => note("QUADRO"));
  });
  new MutationObserver((records) => {
    for (const { removedNodes, addedNodes } of records)
      for (const [what, nodes] of [["saiu", removedNodes], ["entrou", addedNodes]] as const)
        for (const node of nodes)
          if (node instanceof Element && (node.matches("input") || node.querySelector("input"))) note(`${what} ${node.className}`);
  }).observe(document, { childList: true, subtree: true });
}

const WAITS = {
  nada: () => Promise.resolve(),
  quadro: (page: Page) =>
    page.evaluate(
      () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
    ),
};

/** O que houve do foco ao “á”: quanto tempo, e se algum quadro foi desenhado no meio. */
function summary(log: readonly string[]): string {
  const at = (what: RegExp): number => log.findIndex((line) => what.test(line));
  const focus = log.findIndex((line) => /focusin {2}“/.test(line));
  const letter = at(/ input insertText:á/);
  const frame = at(/QUADRO/);
  const time = (index: number): number => Number(log[index]?.split(" ")[0]);
  return `á ${time(letter) - time(focus)} ms depois do foco, ${frame > 0 && frame < letter ? "com" : "sem"} quadro: ${log[letter]}`;
}

for (let turn = 0; turn < 40; turn += 1) {
  for (const [name, wait] of Object.entries(WAITS)) {
    test(`app ${name} ${turn}`, async ({ app }) => {
      await app.page.addInitScript(watchTyping);
      await app.launch({
        documents: [{ name: "contrato.pdf", bytes: textPdf("Contrato", 12), bookmarks: [{ page: 9, name: "Assinaturas" }] }],
        settings: { reading: { sidebar: false } },
      });
      await app.page.keyboard.press("Control+b");
      await app.page.getByRole("button", { name: "Dar nome" }).click();
      const field = app.workspace.getByRole("textbox", { name: "Nome do marcador" });
      await expect(field).toBeFocused();
      await wait(app.page);
      await app.page.keyboard.type(TEXT);
      const value = await field.inputValue();
      const log = await app.page.evaluate(() => Reflect.get(window, "typing") as string[]);
      console.log(`MEDIDA ${value === TEXT ? "certo " : "ERRADO"} app-${name} ${summary(log)}`);
    });
  }

  test(`simples ${turn}`, async ({ page }) => {
    await page.goto("/pdfjs/LICENSE").catch(() => undefined);
    await page.setContent("<button>Dar nome</button><p></p>");
    await page.evaluate(watchTyping);
    await page.evaluate(() => {
      document.querySelector("button")?.addEventListener("click", () => {
        const field = document.createElement("input");
        field.type = "text";
        field.maxLength = 120;
        field.autocomplete = "off";
        field.value = "Página 3";
        document.querySelector("p")?.append(field);
        field.focus();
        field.select();
      });
    });
    await page.getByRole("button").click();
    await expect(page.locator("input")).toBeFocused();
    await page.keyboard.type(TEXT);
    const log = await page.evaluate(() => Reflect.get(window, "typing") as string[]);
    const value = await page.locator("input").inputValue();
    console.log(`MEDIDA ${value === TEXT ? "certo " : "ERRADO"} simples ${summary(log)}`);
  });
}
