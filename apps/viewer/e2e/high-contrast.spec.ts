// O alto contraste do Windows, em que o sistema troca as cores e apaga fundo, sombra e degradê:
// o que a interface dizia só com eles continua a ser dito.

import type { Locator } from "@playwright/test";

import type { Signature } from "../src/ipc";
import { selectLine } from "./annotating";
import { attachment, expect, goodCheck, listing, test } from "./app";
import { requestForm } from "./forms";
import { textPdf } from "./pdf";

const long = "relatorio-anual-de-gestao-do-exercicio-de-2025.pdf";
const documents = [
  { name: "parecer.pdf", bytes: textPdf("Parecer", 2) },
  {
    name: long,
    bytes: textPdf("Relatório", 2),
    listing: listing({ attachments: [attachment()] }),
  },
];

const signature: Signature = {
  kind: "signature",
  signer: "Ana Lima",
  signedAt: null,
  reason: null,
  location: null,
  coverage: "whole_document",
};

const css = (target: Locator, property: string) =>
  target.evaluate((node, name) => getComputedStyle(node).getPropertyValue(name), property);

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`no alto contraste ${colorScheme === "light" ? "claro" : "escuro"}`, () => {
    test.beforeEach(({ app }) => app.page.emulateMedia({ forcedColors: "active", colorScheme }));

    test("a aba da frente mostra o X, e o nome cabe nela", async ({ app }) => {
      await app.launch({ documents });
      const tab = app.page.locator(".tab.active");
      const close = tab.locator(".tab-close");
      expect(await css(close, "color"), "a letra da aba, e não a dos botões").toBe(
        await css(tab, "color"),
      );
      expect(await css(close, "color")).not.toBe(await css(tab, "background-color"));
      const name = tab.locator(".tab-name");
      await expect(name).toHaveText(/^relatorio-.*….*2025$/);
      expect(
        await name.evaluate((node) => node.scrollWidth - node.clientWidth),
        "a fonte é medida mesmo com as cores do sistema",
      ).toBeLessThanOrEqual(1);
    });

    test("os pontos da aba se veem na de trás e na da frente", async ({ app }) => {
      await app.launch({
        documents: [...documents, { name: "pedido.pdf", bytes: requestForm() }],
      });
      await app.workspace.locator('[name="nome"]').first().fill("Ana");
      const unsaved = app.tab("pedido.pdf").locator(".tab-unsaved");
      await expect(unsaved).toBeVisible();
      const front = app.page.locator(".tab.active");
      expect(await css(unsaved, "border-top-color")).toBe(await css(front, "color"));

      const dot = app.tab(long).locator(".tab-dot");
      const behind = () => css(app.page.locator("body"), "background-color");
      expect(await css(dot, "background-color"), "na de trás").not.toBe(await behind());
      await app.tab(long).click();
      await expect
        .poll(async () => (await css(dot, "background-color")) === (await css(front, "color")))
        .toBe(true);
    });

    test("o foco se vê também no item marcado do menu", async ({ app }) => {
      await app.launch({ documents });
      await app.page.getByRole("button", { name: "Modo de página" }).press("Enter");
      const item = app.page.getByRole("menuitemradio", { name: "Vertical" });
      await expect(item).toBeFocused();
      expect(await css(item, "outline-style")).toBe("solid");
      expect(await css(item, "outline-color")).not.toBe(await css(item, "background-color"));
    });

    test("a caixa em foco tem um contorno só, e o diálogo que abre, nenhum", async ({ app }) => {
      await app.launch({ documents });
      await app.page.keyboard.press("Control+f");
      const field = app.page.getByRole("searchbox");
      await expect(field).toBeFocused();
      expect(await css(field, "outline-style")).toBe("none");
      expect(await css(app.page.locator(".search-box"), "outline-style")).toBe("solid");
      await app.page.keyboard.press("Escape");

      await app.page.keyboard.press("Control+d");
      const dialog = app.page.getByRole("dialog", { name: "Propriedades" });
      await expect(dialog).toBeFocused();
      expect(await css(dialog, "outline-style")).toBe("none");
    });

    test("o ícone e a borda do papel seguem o sistema, e não o tema", async ({ app }) => {
      // O tema contrário ao do sistema, em que a cor dele não se leria.
      const theme = colorScheme === "light" ? "dark" : "light";
      const settings = { appearance: { theme } } as const;
      await app.launch({ settings });
      const chip = app.page.locator(".feature-chips .icon").first();
      await expect(chip).toBeVisible();
      expect(await css(chip, "color")).toBe(await css(app.page.locator("body"), "color"));

      await app.launch({
        settings,
        recent: [{ name: "sumiu.pdf", folder: "D:\\", state: "missing" }],
      });
      const state = app.page.locator(".recent-state .icon");
      await expect(state).toBeVisible();
      expect(await css(state, "color")).toBe(await css(app.page.locator("body"), "color"));

      const [first] = documents;
      if (!first) throw new Error("o documento");
      await app.launch({
        settings,
        documents: [{ ...first, signatures: [signature], checks: [goodCheck()] }],
      });
      const notice = app.workspace.getByRole("region", { name: "Assinaturas do documento" });
      const shield = notice.locator(".notice-icon");
      await expect(shield).toBeVisible();
      expect(await css(shield, "color"), "a faixa").toBe(await css(notice, "color"));
      await notice.getByRole("button", { name: "Conferir assinaturas" }).click();
      const verdict = app.page.getByRole("dialog").locator(".signature-verdict");
      await expect(verdict).toContainText("Assinatura conferida");
      expect(await css(verdict.locator(".icon"), "color"), "o veredito").toBe(
        await css(verdict, "color"),
      );

      await app.launch({ settings, documents });
      for (const paper of [".page", ".thumb-frame"]) {
        const sheet = app.workspace.locator(paper).last();
        expect(await css(sheet, "outline-style"), paper).toBe("solid");
      }
    });

    test("o realce continua da cor escolhida sobre o papel", async ({ app }) => {
      await app.launch({ documents: [{ name: "parecer.pdf", bytes: textPdf("Parecer", 1) }] });
      await selectLine(app, "Parecer, página 1");
      await app.page.keyboard.press("Control+h");
      const mark = app.workspace.locator(".canvasWrapper svg.highlight").first();
      await expect(mark).toBeVisible();
      expect(await css(mark, "mix-blend-mode")).toBe("multiply");
    });
  });
}
