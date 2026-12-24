import { expect, test } from "./app";
import { buildPdf } from "./pdf";
import { pageAt, pageField } from "./view";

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
