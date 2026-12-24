import { expect, test } from "./app";
import { buildPdf } from "./pdf";
import { goToPage, pageField, settle } from "./view";

const lines = (text: string) => ({ lines: [text] });

test("a página que não se lê diz isso no lugar dela, e as seguintes continuam", async ({ app }) => {
  const pages = [lines("Um"), { missing: true }, lines("Três"), { missing: true }, lines("Cinco")];
  await app.launch({ documents: [{ name: "danificado.pdf", bytes: buildPdf({ pages }) }] });
  await expect(app.page.locator(".page-total")).toHaveText("de 5");
  await expect(app.workspace.locator(".thumb")).toHaveCount(5);

  const second = app.workspace.locator('.page[data-page-number="2"]');
  await goToPage(app, "2");
  await expect(second).toHaveAccessibleDescription(/^Não foi possível mostrar esta página/);
  const shown = () => second.evaluate((page) => getComputedStyle(page, "::after").content);
  expect(await shown()).toContain("Não foi possível mostrar esta página");
  // O zoom refaz a página, e o motivo continua lá.
  await app.page.keyboard.press("Control+Equal");
  await settle(app);
  expect(await shown()).toContain("Não foi possível mostrar esta página");

  for (const [page, text] of [
    ["3", "Três"],
    ["5", "Cinco"],
  ] as const) {
    await goToPage(app, page);
    await expect(app.workspace.getByText(text, { exact: true })).toBeInViewport();
    await expect(pageField(app)).toHaveValue(page);
  }
  const whole = app.workspace.locator('.page[data-page-number="3"]');
  await expect(whole).not.toHaveAttribute("data-failure");

  await app.page.getByRole("searchbox", { name: "Buscar no documento" }).fill("Cinco");
  await expect(app.page.locator(".search-count")).toHaveText("1 de 1");
});

test("com a última página perdida, as outras se leem e o total é o do arquivo", async ({ app }) => {
  const pages = [lines("Um"), lines("Dois"), { missing: true }];
  await app.launch({ documents: [{ name: "cortado.pdf", bytes: buildPdf({ pages }) }] });
  await expect(app.page.locator(".page-total")).toHaveText("de 3");
  await goToPage(app, "3");
  await expect(app.workspace.locator('.page[data-page-number="3"]')).toHaveAttribute(
    "data-failure",
    /Não foi possível/,
  );
  await goToPage(app, "2");
  await expect(app.workspace.getByText("Dois", { exact: true })).toBeInViewport();
});
