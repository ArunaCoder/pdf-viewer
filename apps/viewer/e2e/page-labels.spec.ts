import type { ViewerApp } from "./app";
import { expect, test } from "./app";
import { buildPdf, textPdf } from "./pdf";
import { goToPage, pageField, settle } from "./view";

const thumb = (app: ViewerApp, page: number) =>
  app.workspace.locator(`.thumb[data-page="${page}"]`);

/** Seis folhas: i, ii, iii, 1, 2 e 3. */
const book = buildPdf({
  pages: Array.from({ length: 6 }, (_, index) => ({ lines: [`folha ${index + 1}`] })),
  pageLabels: "<< /Nums [0 << /S /r >> 3 << /S /D >>] >>",
});

test("as miniaturas mostram os números de página do documento", async ({ app }) => {
  await app.launch({ documents: [{ name: "livro.pdf", bytes: book }] });
  await expect(thumb(app, 3).locator(".thumb-label")).toHaveText("iii");
  await expect(thumb(app, 4).locator(".thumb-label")).toHaveText("1");
  await expect(thumb(app, 4)).toHaveAccessibleName("Página 1, 4 de 6");
});

test("sem numeração própria, as miniaturas mostram a posição", async ({ app }) => {
  await app.launch({ documents: [{ name: "curto.pdf", bytes: textPdf("Curto", 5) }] });
  await expect(thumb(app, 4).locator(".thumb-label")).toHaveText("4");
  await expect(thumb(app, 4)).toHaveAccessibleName("Página 4");
});

test("o campo de página vai ao número do documento e, na falta dele, à posição", async ({
  app,
}) => {
  await app.launch({ documents: [{ name: "livro.pdf", bytes: book }] });
  const total = app.page.locator(".page-total");
  await expect(pageField(app)).toHaveValue("i");
  await expect(total).toHaveText("(1 de 6)");
  for (const { typed, label, position } of [
    { typed: "2", label: "2", position: 5 },
    { typed: "III", label: "iii", position: 3 },
    { typed: "4", label: "1", position: 4 },
  ]) {
    await goToPage(app, typed);
    await expect(pageField(app), `“${typed}”`).toHaveValue(label);
    await expect(total).toHaveText(`(${position} de 6)`);
    await expect(app.workspace.getByText(`folha ${position}`)).toBeInViewport();
  }

  await goToPage(app, "xx");
  await expect(pageField(app)).toHaveAttribute("aria-invalid", "true");
  await expect(total, "sem sair do lugar").toHaveText("(4 de 6)");
});

test("Enter no campo de página, sem mudar o número, não sai do lugar", async ({ app }) => {
  // Um contrato de quatro folhas e um anexo de outras quatro, que recomeça no 1.
  const bytes = textPdf("Contrato", 8, { pageLabels: "<< /Nums [0 << /S /D >> 4 << /S /D >>] >>" });
  await app.launch({ documents: [{ name: "contrato.pdf", bytes }] });
  const total = app.page.locator(".page-total");
  await goToPage(app, "7");
  await expect(total).toHaveText("(7 de 8)");
  await expect(pageField(app)).toHaveValue("3");
  await settle(app);

  await app.page.keyboard.press("Control+g");
  await app.page.keyboard.press("Enter");
  await settle(app);
  await expect(total).toHaveText("(7 de 8)");

  await goToPage(app, "2");
  await expect(total, "um número repetido é o da parte que se lê").toHaveText("(6 de 8)");
});
