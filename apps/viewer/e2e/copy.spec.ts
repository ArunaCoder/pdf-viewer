import type { ViewerApp } from "./app";
import { expect, test } from "./app";
import { buildPdf, textPdf } from "./pdf";
import { area, pageAt } from "./view";

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

const twoTabs = [
  { name: "sigiloso.pdf", bytes: textPdf("Sigiloso", 12) },
  { name: "publico.pdf", bytes: textPdf("Publico", 12) },
];

/** As páginas de "Publico" na área de transferência, com quantas vezes cada uma aparece. */
async function copiedPages(app: ViewerApp): Promise<string[]> {
  await expect(app.page.getByText("Texto do documento copiado.")).toBeVisible();
  const copied = await app.page.evaluate(() => navigator.clipboard.readText());
  expect(copied).not.toContain("Sigiloso");
  return copied.match(/Publico, página \d+/g) ?? [];
}

const everyPage = Array.from({ length: 12 }, (_, index) => `Publico, página ${index + 1}`);

test("Ctrl+A e Ctrl+C levam só o documento da aba ativa, inteiro", async ({ app }) => {
  await app.launch({ documents: twoTabs });
  // As duas abas já mostraram páginas: as duas têm texto na janela.
  await app.tab("sigiloso.pdf").click();
  await app.waitForPage();
  await app.tab("publico.pdf").click();
  await app.waitForPage();
  await area(app).focus();
  await app.page.keyboard.press("Control+a");
  await app.page.keyboard.press("Control+c");
  expect(await copiedPages(app), "cada página, uma vez só").toEqual(everyPage);
});

test("Selecionar tudo e Copiar, pelo menu da página, levam o mesmo que o teclado", async ({
  app,
}) => {
  await app.launch({ documents: twoTabs });
  const { page } = app;
  const choose = (name: string) => page.getByRole("menuitem", { name }).click();
  await pageAt(app, 1).click({ button: "right", position: { x: 300, y: 5 } });
  await choose("Selecionar tudo");
  await app.workspace.getByText("Publico, página 1", { exact: true }).click({ button: "right" });
  await choose("Copiar");
  expect(await copiedPages(app)).toEqual(everyPage);
  await expect(page.getByText("Não foi possível copiar.")).toHaveCount(0);
});

test("um trecho selecionado é copiado como está", async ({ app }) => {
  await app.launch({ documents: [{ name: "oficio.pdf", bytes: textPdf("Ofício", 2) }] });
  await app.workspace.getByText("Ofício, página 1").click({ clickCount: 3 });
  await app.page.keyboard.press("Control+c");
  const copied = await app.page.evaluate(() => navigator.clipboard.readText());
  expect(copied.trim()).toBe("Ofício, página 1");
});

test("um documento sem texto avisa, e a área de transferência fica como estava", async ({
  app,
}) => {
  await app.launch({ documents: [{ name: "imagem.pdf", bytes: buildPdf({ pages: [{}, {}] }) }] });
  await app.page.evaluate(() => navigator.clipboard.writeText("anterior"));
  await area(app).focus();
  await app.page.keyboard.press("Control+a");
  await app.page.keyboard.press("Control+c");
  await expect(app.page.getByText("Este documento não tem texto para copiar.")).toBeVisible();
  expect(await app.page.evaluate(() => navigator.clipboard.readText())).toBe("anterior");
});
