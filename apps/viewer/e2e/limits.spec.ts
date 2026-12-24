import { expect, test } from "./app";
import { buildPdf } from "./pdf";
import { pageAt } from "./view";

test("a imagem grande demais não se desenha, e o resto da página sim", async ({ app }) => {
  const bytes = buildPdf({ pages: [{ lines: ["Texto da página"], hugeImage: true }] });
  expect(bytes.length, "o arquivo é pequeno, e só a imagem é enorme").toBeLessThan(200_000);
  await app.launch({ documents: [{ name: "planta.pdf", bytes }] });
  await expect(app.workspace.getByText("Texto da página")).toBeVisible();

  // A camada de texto só nasce depois de a página inteira estar desenhada.
  const middle = await pageAt(app, 1)
    .locator("canvas")
    .evaluate((canvas: HTMLCanvasElement) =>
      Array.from(
        canvas.getContext("2d")?.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data ?? [],
      ),
    );
  expect(middle, "o meio da página é papel, e não a imagem preta").toEqual([255, 255, 255, 255]);
});
