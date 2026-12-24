// Temporário: por que o cursor pula para o começo depois do "á" digitado, no Windows.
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
  new MutationObserver((records) => {
    for (const { removedNodes, addedNodes } of records)
      for (const [what, nodes] of [["saiu", removedNodes], ["entrou", addedNodes]] as const)
        for (const node of nodes)
          if (node instanceof Element && (node.matches("input") || node.querySelector("input"))) note(`${what} ${node.className}`);
  }).observe(document, { childList: true, subtree: true });
}

for (let turn = 0; turn < 60; turn += 1) {
  test(`app ${turn}`, async ({ app }) => {
    await app.page.addInitScript(watchTyping);
    await app.launch({
      documents: [{ name: "contrato.pdf", bytes: textPdf("Contrato", 12), bookmarks: [{ page: 9, name: "Assinaturas" }] }],
      settings: { reading: { sidebar: false } },
    });
    await app.page.keyboard.press("Control+b");
    await app.page.getByRole("button", { name: "Dar nome" }).click();
    const field = app.workspace.getByRole("textbox", { name: "Nome do marcador" });
    await expect(field).toBeFocused();
    await app.page.keyboard.type(TEXT);
    const value = await field.inputValue();
    const log = await app.page.evaluate(() => Reflect.get(window, "typing") as string[]);
    expect(value, log.slice(-90).join("\n")).toBe(TEXT);
  });

  test(`simples ${turn}`, async ({ page }) => {
    await page.addInitScript(watchTyping);
    await page.goto("/pdfjs/LICENSE").catch(() => undefined);
    await page.setContent("<button>Dar nome</button><p></p>");
    await page.evaluate(() => {
      document.querySelector("button")?.addEventListener("click", () => {
        const field = document.createElement("input");
        field.value = "Página 3";
        document.querySelector("p")?.append(field);
        field.focus();
        field.select();
      });
    });
    await page.getByRole("button").click();
    await expect(page.locator("input")).toBeFocused();
    await page.keyboard.type(TEXT);
    const log = await page.evaluate(() => Reflect.get(window, "typing") as string[] | undefined);
    expect(await page.locator("input").inputValue(), (log ?? []).slice(-90).join("\n")).toBe(TEXT);
  });
}
