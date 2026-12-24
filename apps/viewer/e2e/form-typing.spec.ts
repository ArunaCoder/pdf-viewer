import { expect, test } from "./app";
import { buildPdf } from "./pdf";
import { goToPage, pageAt, pageField } from "./view";

test("a letra digitada numa lista do formulário escolhe a opção, e não troca a página", async ({
  app,
}) => {
  const fields = [
    {
      kind: "choice" as const,
      name: "resposta",
      rect: { x: 60, y: 600, width: 200, height: 24 },
      options: ["Sim", "Não se aplica", "Parcial"],
      value: "Sim",
    },
  ];
  const bytes = buildPdf({ pages: [{ lines: ["Ficha"], fields }, { lines: ["Verso"] }] });
  await app.launch({ documents: [{ name: "ficha.pdf", bytes }] });
  const list = pageAt(app, 1).locator("select");
  await list.focus();
  await app.page.keyboard.press("n");
  await expect(list.locator("option:checked")).toHaveText("Não se aplica");
  await app.page.keyboard.press("End");
  await expect(list.locator("option:checked")).toHaveText("Parcial");
  await expect(pageField(app)).toHaveValue("1");
  await expect(list).toBeFocused();
});

test("a página redesenhada mostra o que se escreveu, e não o que o arquivo trazia", async ({
  app,
}) => {
  const rect = { x: 60, y: 600, width: 200, height: 24 };
  const field = { kind: "text" as const, name: "nome", rect, value: "Ana", drawn: "Ana" };
  const first = { lines: ["Ficha"], fields: [field] };
  const pages = [first, ...Array.from({ length: 14 }, () => ({ lines: ["Verso"] }))];
  const bytes = buildPdf({ pages, needAppearances: false });
  await app.launch({ documents: [{ name: "ficha.pdf", bytes }] });
  const name = pageAt(app, 1).locator("input");
  await expect(name).toHaveValue("Ana");
  await name.fill("Bento");
  await name.press("Tab");
  // O pdf.js guarda as últimas páginas desenhadas: a primeira só sai depois de várias outras.
  for (let page = 2; page <= 15; page += 1) {
    await goToPage(app, page);
    await expect(pageAt(app, page).locator("canvas").first()).toBeVisible();
  }
  await expect(name).toHaveCount(0);
  await goToPage(app, 1);
  await expect(name).toHaveValue("Bento");
});
