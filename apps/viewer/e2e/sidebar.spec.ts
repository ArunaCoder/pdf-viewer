import type { ViewerApp } from "./app";
import { expect, test } from "./app";
import { textPdf } from "./pdf";
import { area, goToPage, pageField, settle } from "./view";

const thumbs = (app: ViewerApp) => app.workspace.getByRole("listbox", { name: "Páginas" });
const thumb = (app: ViewerApp, page: number) => thumbs(app).locator(`.thumb[data-page="${page}"]`);

test("as miniaturas que saem de vista devolvem a memória", async ({ app }) => {
  await app.launch({ documents: [{ name: "longo.pdf", bytes: textPdf("Longo", 160) }] });
  for (let page = 1; page <= 160; page += 12) {
    await thumb(app, page).scrollIntoViewIfNeeded();
    await expect(thumb(app, page).locator("canvas")).toBeVisible();
  }
  await expect.poll(() => thumbs(app).locator("canvas").count()).toBeLessThanOrEqual(60);
  await thumb(app, 1).scrollIntoViewIfNeeded();
  await expect(thumb(app, 1).locator("canvas"), "a que volta é desenhada de novo").toBeVisible();
});

test("arrastar a lista até o fim não deixa uma fila de miniaturas para trás", async ({ app }) => {
  await app.launch({ documents: [{ name: "longo.pdf", bytes: textPdf("Longo", 300) }] });
  await expect(thumb(app, 1).locator("canvas")).toBeVisible();
  await app.workspace.locator(".sidebar-panel:visible").evaluate(async (element) => {
    for (let top = 0; top < element.scrollHeight; top += 1500) {
      element.scrollTo(0, top);
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    element.scrollTo(0, element.scrollHeight);
  });
  await expect(thumb(app, 300).locator("canvas")).toBeVisible();
  expect(await thumbs(app).locator("canvas").count()).toBeLessThanOrEqual(60);
});

test("com a barra fechada nenhuma miniatura é desenhada, e ao abrir ela mostra a página", async ({
  app,
}) => {
  await app.launch({ documents: [{ name: "longo.pdf", bytes: textPdf("Longo", 80) }] });
  await app.page.keyboard.press("F4");
  await expect(thumbs(app)).toBeHidden();
  const before = await thumbs(app).locator("canvas").count();
  await goToPage(app, 60);
  await settle(app);
  await app.page.waitForTimeout(300);
  expect(await thumbs(app).locator("canvas").count()).toBe(before);
  await app.page.keyboard.press("F4");
  await expect(thumb(app, 60)).toBeInViewport();
  await expect(thumb(app, 60).locator("canvas")).toBeVisible();
});

test("fechar a barra pelo teclado devolve o foco ao documento", async ({ app }) => {
  await app.launch({ documents: [{ name: "curto.pdf", bytes: textPdf("Curto", 5) }] });
  await thumb(app, 1).focus();
  await app.page.keyboard.press("F4");
  await expect(area(app)).toBeFocused();
});

test("a lista não se mexe quando a página atual muda", async ({ app }) => {
  await app.launch({ documents: [{ name: "curto.pdf", bytes: textPdf("Curto", 5) }] });
  await expect(thumb(app, 3).locator("canvas")).toBeVisible();
  const top = (): Promise<number> =>
    thumb(app, 3).evaluate((element: HTMLElement) => element.offsetTop);
  const before = await top();
  await goToPage(app, 4);
  await expect(thumb(app, 4)).toHaveAttribute("aria-selected", "true");
  expect(await top()).toBe(before);
});

test("as setas andam pelas miniaturas e o Enter vai à página", async ({ app }) => {
  await app.launch({ documents: [{ name: "curto.pdf", bytes: textPdf("Curto", 5) }] });
  await thumb(app, 1).focus();
  await app.page.keyboard.press("ArrowDown");
  await app.page.keyboard.press("ArrowDown");
  await expect(thumb(app, 3)).toBeFocused();
  await expect(pageField(app)).toHaveValue("1");
  await app.page.keyboard.press("Enter");
  await expect(pageField(app)).toHaveValue("3");
});

test("as miniaturas giram com o documento e conservam a proporção da página", async ({ app }) => {
  await app.launch({ documents: [{ name: "curto.pdf", bytes: textPdf("Curto", 5) }] });
  const ratio = (): Promise<number> =>
    thumb(app, 1)
      .locator("canvas")
      .evaluate((canvas: HTMLCanvasElement) => canvas.width / canvas.height);
  await expect(thumb(app, 1).locator("canvas")).toBeVisible();
  expect(await ratio()).toBeCloseTo(595 / 842, 1);
  await app.page.keyboard.press("Control+r");
  await expect.poll(ratio).toBeCloseTo(842 / 595, 1);
});

test("as setas trocam a seção da barra, e o Tab entra no conteúdo dela", async ({ app }) => {
  const bytes = textPdf("Manual", 3, { outline: [{ title: "Introdução", page: 1 }] });
  await app.launch({ documents: [{ name: "manual.pdf", bytes }] });
  await app.page.getByRole("tab", { name: "Páginas" }).focus();
  await app.page.keyboard.press("ArrowRight");
  await expect(app.page.getByRole("tab", { name: "Sumário" })).toBeFocused();
  await expect(app.page.getByRole("tabpanel", { name: "Sumário" })).toBeVisible();
  await expect(thumbs(app)).toBeHidden();
  await app.page.keyboard.press("Tab");
  await expect(app.page.getByRole("button", { name: "Marcar a página 1" })).toBeFocused();
  await app.page.keyboard.press("Tab");
  await expect(app.page.getByRole("treeitem", { name: "Introdução" })).toBeFocused();
});

test("o Enter na seta do sumário abre o item, sem sair da página", async ({ app }) => {
  const bytes = textPdf("Manual", 3, {
    outline: [
      { title: "Introdução", page: 1 },
      { title: "Capítulo final", page: 2, children: [{ title: "Seção interna", page: 3 }] },
    ],
  });
  await app.launch({ documents: [{ name: "manual.pdf", bytes }] });
  await app.page.getByRole("tab", { name: "Sumário" }).click();
  const inner = app.page.getByRole("treeitem", { name: "Seção interna" });
  await expect(app.page.getByRole("treeitem", { name: "Capítulo final" })).toBeVisible();
  const visible = await inner.isVisible();
  await app.page.locator(".outline-toggle").first().focus();
  await app.page.keyboard.press("Enter");
  await expect(inner).toBeVisible({ visible: !visible });
  await expect(pageField(app)).toHaveValue("1");
});
