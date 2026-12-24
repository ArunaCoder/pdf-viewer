import { expect, test } from "./app";
import { buildPdf, textPdf } from "./pdf";
import { area } from "./view";

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

test("Ctrl+A e Ctrl+C levam só o documento da aba ativa, inteiro", async ({ app }) => {
  await app.launch({
    documents: [
      { name: "sigiloso.pdf", bytes: textPdf("Sigiloso", 12) },
      { name: "publico.pdf", bytes: textPdf("Publico", 12) },
    ],
  });
  // As duas abas já mostraram páginas: as duas têm texto na janela.
  await app.tab("sigiloso.pdf").click();
  await app.waitForPage();
  await app.tab("publico.pdf").click();
  await app.waitForPage();
  await area(app).focus();
  await app.page.keyboard.press("Control+a");
  await app.page.keyboard.press("Control+c");
  await expect(app.page.getByText("Texto do documento copiado.")).toBeVisible();
  const copied = await app.page.evaluate(() => navigator.clipboard.readText());
  expect(copied).not.toContain("Sigiloso");
  for (let page = 1; page <= 12; page += 1) expect(copied).toContain(`Publico, página ${page}`);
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
