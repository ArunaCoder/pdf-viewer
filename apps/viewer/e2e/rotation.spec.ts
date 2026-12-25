import { expect, test } from "./app";
import { textPdf } from "./pdf";
import { chooseView, chooseZoom, goToPage, pageField, readingPoint, settle } from "./view";

const ZOOMS = ["Automático (até 125%)", "Ajustar à largura", "Página inteira", "Tamanho real"];
const MODES = ["Vertical", "Horizontal", "Várias por linha", "Uma página por vez"];

for (const mode of MODES) {
  test(`girar fica na mesma página, com a rolagem "${mode}"`, async ({ app }) => {
    await app.launch({ documents: [{ name: "longo.pdf", bytes: textPdf("Longo", 60) }] });
    await chooseView(app, mode);
    for (const zoom of ZOOMS) {
      await chooseZoom(app, zoom);
      await goToPage(app, 30);
      await settle(app);
      for (const keys of ["r", "r", "Shift+R"]) {
        await app.page.keyboard.press(`Control+${keys}`);
        await settle(app);
        await expect(pageField(app), `${zoom}, ${keys}`).toHaveValue("30");
      }
      if (mode === "Vertical") expect((await readingPoint(app)).page).toBe(30);
    }
  });
}
