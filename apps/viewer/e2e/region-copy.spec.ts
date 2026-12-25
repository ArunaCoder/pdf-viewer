// Levar o conteúdo para fora: uma região da página como imagem, e o texto num arquivo.

import { drag, editors, pickTool } from "./annotating";
import { expect, test, type ViewerApp } from "./app";
import { buildPdf, textPdf } from "./pdf";
import { chooseMore, pageAt } from "./view";

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

/** O bit da permissão de copiar, desligado. */
const NO_COPY = -4 & ~16;

const hint = (app: ViewerApp) => app.workspace.locator(".area-hint");

/** A imagem copiada: o tamanho dela e quantos pixels não são do branco do papel. */
async function copiedImage(app: ViewerApp) {
  return app.page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const image = await createImageBitmap((await item?.getType("image/png")) as Blob);
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    let inked = 0;
    for (let at = 0; at < data.length; at += 4) {
      if ((data[at] ?? 0) < 200 || (data[at + 1] ?? 0) < 200) inked += 1;
    }
    return { width: image.width, height: image.height, inked };
  });
}

test("a região marcada vai como imagem, nítida, com o que se anotou e não salvou", async ({
  app,
}) => {
  const blank = buildPdf({ pages: [{ lines: ["Topo"] }, { lines: ["Dois"] }] });
  await app.launch({ documents: [{ name: "a.pdf", bytes: blank }] });
  const { page } = app;
  await page.keyboard.press("Control+1");
  await page.keyboard.press("Control+Shift+C");
  await expect(hint(app)).toContainText("Arraste sobre a região a copiar");
  await drag(app, 1, [200, 300], [340, 380]);
  await expect(page.locator(".toast-success")).toHaveText(/^Região copiada como imagem\.$/);
  const empty = await copiedImage(app);
  // 140 por 80 pixels a 96 por polegada, em 200 por polegada.
  expect(empty.width).toBeCloseTo((140 * 200) / 96, -1);
  expect(empty.height).toBeCloseTo((80 * 200) / 96, -1);
  expect(empty.inked, "ali só há papel").toBe(0);

  await page.keyboard.press("Control+e");
  await pickTool(app, "Desenhar");
  await drag(app, 1, [220, 310], [320, 370]);
  await page.keyboard.press("Control+Shift+C");
  await expect(hint(app)).toBeVisible();
  await expect(editors(app, "ink"), "o desenho a meio entrou no documento").toHaveCount(1);
  await drag(app, 1, [200, 300], [340, 380]);
  await expect.poll(async () => (await copiedImage(app)).inked).toBeGreaterThan(200);
});

test("pelo teclado, o Enter copia a página inteira", async ({ app }) => {
  await app.launch({ documents: [{ name: "a.pdf", bytes: textPdf("A", 2) }] });
  await chooseMore(app, "Copiar região");
  await expect(hint(app)).toContainText("Enter copia a página inteira");
  await app.page.keyboard.press("Enter");
  await expect(app.page.locator(".toast-success")).toContainText("Região copiada");
  const { width, height, inked } = await copiedImage(app);
  expect(width / height, "a proporção da folha A4").toBeCloseTo(595 / 842, 2);
  expect(inked).toBeGreaterThan(0);
});

test("a restrição do autor é dita, e a cópia sai mesmo assim", async ({ app }) => {
  const bytes = textPdf("Restrito", 1, { permissions: NO_COPY });
  await app.launch({ documents: [{ name: "a.pdf", bytes }] });
  await app.page.keyboard.press("Control+Shift+C");
  await expect(hint(app)).toBeVisible();
  await app.page.keyboard.press("Enter");
  await expect(app.page.locator(".toast-success")).toContainText(
    "O autor do documento pediu que o conteúdo não seja copiado.",
  );
  expect((await copiedImage(app)).inked).toBeGreaterThan(0);

  await app.page.keyboard.press("Control+a");
  await app.page.keyboard.press("Control+c");
  await expect(
    app.page.locator(".toast-success", { hasText: "Texto do documento copiado." }),
  ).toContainText("O autor do documento pediu");
});

test("onde não há página, nada é copiado", async ({ app }) => {
  await app.launch({ documents: [{ name: "a.pdf", bytes: textPdf("A", 1) }] });
  await app.page.keyboard.press("Control+0");
  await app.page.keyboard.press("Control+Shift+C");
  await expect(hint(app)).toBeVisible();
  const { mouse } = app.page;
  const sheet = await pageAt(app, 1).boundingBox();
  if (!sheet) throw new Error("the page is not on screen");
  await mouse.move(sheet.x - 60, sheet.y + 100);
  await mouse.down();
  await mouse.move(sheet.x - 20, sheet.y + 200, { steps: 3 });
  await mouse.up();
  await expect(app.page.locator(".toast-info")).toContainText("Não há página");
});

/** O texto do arquivo que o Rust recebeu para gravar. */
async function exported(app: ViewerApp): Promise<string> {
  const call = (await app.calls("export_text")).at(-1);
  expect(call?.headers).toEqual({ "document-id": "1" });
  return Buffer.from(call?.body ?? "", "base64").toString("utf8");
}

test("exportar o texto leva todas as páginas, também as que ninguém viu", async ({ app }) => {
  const pages = Array.from({ length: 30 }, (_, index) => ({
    lines: [`Ofício, página ${index + 1}`, "A verificação"],
  }));
  await app.launch({ documents: [{ name: "a.pdf", bytes: buildPdf({ pages }) }] });
  await chooseMore(app, "Exportar texto…");
  await expect(app.page.locator(".toast-success")).toHaveText(
    /^Texto salvo em C:\\Documentos\\texto\.txt\.$/,
  );
  const text = await exported(app);
  // No começo, a marca que os programas antigos do Windows esperam.
  expect(text).toBe(`\ufeff${pages.map(({ lines }) => lines.join("\r\n")).join("\r\n\r\n")}`);
});

test("sem texto não há o que exportar, e desistir do lugar não diz nada", async ({ app }) => {
  await app.launch({
    documents: [
      { name: "texto.pdf", bytes: textPdf("A", 1) },
      { name: "imagem.pdf", bytes: buildPdf({ pages: [{}] }) },
    ],
    responses: { export_text: null },
  });
  await app.page.keyboard.press("Control+Shift+X");
  await expect(app.page.locator(".toast-info")).toContainText("não tem texto para exportar");
  expect(await app.calls("export_text")).toEqual([]);

  await app.tab("texto.pdf").click();
  await app.waitForPage();
  await app.page.keyboard.press("Control+Shift+X");
  await expect.poll(async () => (await app.calls("export_text")).length).toBe(1);
  await expect(app.page.locator(".toast-progress")).toHaveCount(0);
  await expect(app.page.locator(".toast-success, .toast-error")).toHaveCount(0);
});

test("o arquivo em uso não é trocado pelo texto, e a pessoa sabe por quê", async ({ app }) => {
  await app.launch({
    documents: [{ name: "a.pdf", bytes: textPdf("A", 1, { permissions: NO_COPY }) }],
    failures: { export_text: "overwrites_source" },
  });
  await app.page.keyboard.press("Control+Shift+X");
  await expect(app.page.locator(".toast-error")).toContainText("Escolha outro nome");
});
