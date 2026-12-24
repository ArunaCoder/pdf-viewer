import type { ViewerApp } from "./app";
import { expect, test } from "./app";
import { buildPdf, textPdf } from "./pdf";

const thumb = (app: ViewerApp, page: number) =>
  app.workspace.locator(`.thumb[data-page="${page}"]`);

test("as miniaturas mostram os números de página do documento", async ({ app }) => {
  const bytes = buildPdf({
    pages: Array.from({ length: 6 }, (_, index) => ({ lines: [`folha ${index + 1}`] })),
    pageLabels: "<< /Nums [0 << /S /r >> 3 << /S /D >>] >>",
  });
  await app.launch({ documents: [{ name: "livro.pdf", bytes }] });
  await expect(thumb(app, 3).locator(".thumb-label")).toHaveText("iii");
  await expect(thumb(app, 4).locator(".thumb-label")).toHaveText("1");
  await expect(thumb(app, 4)).toHaveAccessibleName("Página 1, 4 de 6");
});

test("sem numeração própria, as miniaturas mostram a posição", async ({ app }) => {
  await app.launch({ documents: [{ name: "curto.pdf", bytes: textPdf("Curto", 5) }] });
  await expect(thumb(app, 4).locator(".thumb-label")).toHaveText("4");
  await expect(thumb(app, 4)).toHaveAccessibleName("Página 4");
});
