import { expect, test } from "./app";
import { buildPdf, textPdf } from "./pdf";
import { area, chooseView, chooseZoom, expectFittedWidth, pageAt, pageWidth, settle } from "./view";

const report = [{ name: "relatorio.pdf", bytes: textPdf("Relatório", 6) }];

test("o zoom ajustado acompanha a janela, a barra lateral e a gaveta", async ({ app }) => {
  await app.launch({ documents: report });
  await chooseZoom(app, "Ajustar à largura");
  await expectFittedWidth(app);
  const start = await pageWidth(app);

  await app.page.keyboard.press("F4");
  await expect.poll(() => pageWidth(app)).toBeGreaterThan(start + 150);
  await expectFittedWidth(app);

  await app.page.keyboard.press("Control+Shift+A");
  await expect.poll(() => pageWidth(app)).toBeLessThan(start);
  await expectFittedWidth(app);

  await app.page.setViewportSize({ width: 1000, height: 700 });
  await expectFittedWidth(app);
});

test("página inteira continua inteira quando a janela diminui", async ({ app }) => {
  await app.launch({ documents: report });
  await chooseZoom(app, "Página inteira");
  await app.page.setViewportSize({ width: 1200, height: 600 });
  await expect
    .poll(async () => {
      const page = await pageAt(app, 1).boundingBox();
      const view = await area(app).boundingBox();
      return (view?.height ?? 0) - (page?.height ?? 0);
    })
    .toBeGreaterThanOrEqual(0);
});

test("o zoom em porcentagem não muda com a janela", async ({ app }) => {
  await app.launch({ documents: report });
  await chooseZoom(app, "Tamanho real");
  const before = await pageWidth(app);
  await app.page.setViewportSize({ width: 1000, height: 700 });
  await settle(app);
  await app.page.waitForTimeout(300);
  expect(await pageWidth(app)).toBeCloseTo(before, 0);
});

test("num documento de larguras variadas, a página ajustada fica no meio", async ({ app }) => {
  const wide = buildPdf({
    pages: [{ lines: ["retrato"] }, { size: [1684, 595], lines: ["prancha"] }],
  });
  await app.launch({ documents: [{ name: "planta.pdf", bytes: wide }] });
  await chooseZoom(app, "Ajustar à largura");
  await expectFittedWidth(app);
  const page = await pageAt(app, 1).boundingBox();
  const view = await area(app).boundingBox();
  expect(page?.x).toBeGreaterThanOrEqual(view?.x ?? 0);
  expect((page?.x ?? 0) + (page?.width ?? 0)).toBeLessThanOrEqual(
    (view?.x ?? 0) + (view?.width ?? 0),
  );
});

test("lado a lado, as duas páginas cabem na largura, sem corte", async ({ app }) => {
  await app.launch({ documents: report });
  await chooseView(app, "Ímpares à esquerda");
  await chooseZoom(app, "Ajustar à largura");
  await settle(app);
  const view = await area(app).evaluate((element) => {
    const { left } = element.getBoundingClientRect();
    return {
      left,
      right: left + element.clientWidth,
      extra: element.scrollWidth - element.clientWidth,
    };
  });
  expect(view.extra, "nada fica para fora").toBe(0);
  const [first, second] = await Promise.all([
    pageAt(app, 1).boundingBox(),
    pageAt(app, 2).boundingBox(),
  ]);
  if (!first || !second) throw new Error("as duas primeiras páginas ficam na mesma linha");
  expect(second.y).toBeCloseTo(first.y, 0);
  expect(first.x).toBeGreaterThanOrEqual(view.left);
  expect(second.x, "com um vão entre as páginas").toBeGreaterThan(first.x + first.width + 4);
  expect(second.x + second.width).toBeLessThanOrEqual(view.right);
});

test("em fila horizontal, a página inteira cabe na altura", async ({ app }) => {
  await app.launch({ documents: report });
  await chooseView(app, "Horizontal");
  await chooseZoom(app, "Página inteira");
  await settle(app);
  const overflow = await area(app).evaluate(
    (element) => element.scrollHeight - element.clientHeight,
  );
  expect(overflow).toBe(0);
});
