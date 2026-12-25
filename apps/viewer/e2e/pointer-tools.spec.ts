// O que o mouse faz na página: selecionar, arrastar com a mão, ampliar uma área, anotar. Uma
// coisa por vez, e a barra diz qual.

import { bar, drag, editors, pickTool } from "./annotating";
import { expect, test, type ViewerApp } from "./app";
import { buildPdf, textPdf } from "./pdf";
import { area, pageAt, pageField, pageWidth, settle } from "./view";

const documents = [{ name: "relatorio.pdf", bytes: textPdf("Relatório", 6) }];

const button = (app: ViewerApp, name: string) =>
  app.page.locator(".pointer-tools").getByRole("button", { name, exact: true });

const selected = (app: ViewerApp) =>
  app.page.evaluate(() => document.getSelection()?.toString() ?? "");

const hint = (app: ViewerApp) => app.workspace.locator(".area-hint");

/** Dos três botões, só `name` está ligado; a barra o mostra no quadro seguinte ao da troca. */
const expectInUse = (app: ViewerApp, name: string, message?: string) =>
  expect
    .poll(
      () =>
        app.page
          .locator(".pointer-tools button[aria-pressed=true]")
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label"))),
      message,
    )
    .toEqual([name]);

test("a mão arrasta a página, não seleciona texto e continua seguindo os links", async ({
  app,
}) => {
  const links = [{ rect: { x: 60, y: 600, width: 200, height: 30 }, page: 3 }];
  const pages = [{ lines: ["Primeira linha", "Segunda linha"], links }, {}, { lines: ["Três"] }];
  await app.launch({ documents: [{ name: "a.pdf", bytes: buildPdf({ pages }) }] });
  await app.page.keyboard.press("h");
  await expect(button(app, "Mão")).toHaveAttribute("aria-pressed", "true");
  await expect(pageAt(app, 1)).toHaveCSS("cursor", "grab");
  const before = await area(app).evaluate((node) => node.scrollTop);

  await drag(app, 1, [120, 550], [140, 300]);
  const moved = () => area(app).evaluate((node) => node.scrollTop);
  await expect.poll(async () => (await moved()) - before).toBeCloseTo(250, -1);
  expect(await selected(app)).toBe("");
  await expect(area(app), "solto o botão, a mão abre").not.toHaveClass(/grabbing/);

  await app.workspace.locator(".linkAnnotation a").first().click();
  await expect(pageField(app)).toHaveValue("3");
});

test("selecionar, mão e anotar se excluem, e o Esc volta a selecionar", async ({ app }) => {
  await app.launch({ documents });
  const { page } = app;
  await expectInUse(app, "Selecionar texto");
  await button(app, "Mão").click();
  await expectInUse(app, "Mão");

  await page.keyboard.press("Control+e");
  await expect(bar(app)).toBeVisible();
  await expectInUse(app, "Anotar", "anotar larga a mão");
  await expect(area(app)).not.toHaveClass(/hand/);

  await button(app, "Mão").click();
  await expect(bar(app), "a mão fecha a barra de anotação").toBeHidden();
  await expectInUse(app, "Mão");

  await page.keyboard.press("Escape");
  await expectInUse(app, "Selecionar texto");
  await expect(area(app)).toBeFocused();
});

test.describe("o espaço", () => {
  const scrolled = (app: ViewerApp) => area(app).evaluate(({ scrollTop }) => scrollTop);

  test("apertado, é a mão enquanto dura, e o que ela arrasta não rola mais ao soltar", async ({
    app,
  }) => {
    await app.launch({ documents });
    const { keyboard } = app.page;
    await settle(app);
    const before = await scrolled(app);
    await keyboard.down("Space");
    await expect(pageAt(app, 1)).toHaveCSS("cursor", "grab");
    await drag(app, 1, [120, 450], [140, 200]);
    await keyboard.up("Space");
    await settle(app);
    expect((await scrolled(app)) - before).toBeCloseTo(250, -1);
    expect(await selected(app), "o arrasto não seleciona").toBe("");
    await expectInUse(app, "Selecionar texto", "a ferramenta em uso é a mesma");
    await expect(pageAt(app, 1)).not.toHaveCSS("cursor", "grab");
  });

  test("tocado, desce uma tela; segurado sem arrastar, não rola", async ({ app }) => {
    await app.launch({ documents });
    const { page } = app;
    await settle(app);
    const before = await scrolled(app);
    const screen = await area(app).evaluate(({ clientHeight }) => clientHeight * 0.875);
    await page.keyboard.press("Space");
    await expect.poll(async () => (await scrolled(app)) - before).toBeCloseTo(screen, -1);
    await settle(app);
    const after = await scrolled(app);
    await page.keyboard.down("Space");
    await page.waitForTimeout(700);
    await page.keyboard.up("Space");
    await settle(app);
    expect(await scrolled(app)).toBe(after);
  });

  test("a mão dele vem por cima da caneta, que não risca", async ({ app }) => {
    await app.launch({ documents });
    const { page } = app;
    await page.keyboard.press("Control+e");
    await pickTool(app, "Desenhar");
    await area(app).focus();
    await settle(app);
    const before = await scrolled(app);
    await page.keyboard.down("Space");
    await drag(app, 1, [200, 450], [220, 200]);
    await page.keyboard.up("Space");
    await settle(app);
    expect((await scrolled(app)) - before).toBeCloseTo(250, -1);
    await expect(editors(app, "ink")).toHaveCount(0);

    await drag(app, 1, [200, 450], [260, 500]);
    await pickTool(app, "Selecionar");
    await expect(editors(app, "ink"), "solto o espaço, a caneta volta").toHaveCount(1);
  });

  test("num campo é letra, num botão é clique, e a janela que sai da frente o solta", async ({
    app,
  }) => {
    await app.launch({ documents });
    const { page } = app;
    await settle(app);
    const before = await scrolled(app);
    await page.keyboard.press("Control+f");
    await page.keyboard.type("a b");
    await expect(page.getByRole("searchbox")).toHaveValue("a b");
    await expect(area(app)).not.toHaveClass(/held/);
    await button(app, "Mão").focus();
    await page.keyboard.press("Space");
    await expectInUse(app, "Mão");
    expect(await scrolled(app)).toBe(before);

    await area(app).focus();
    await page.keyboard.down("Space");
    await expect(area(app)).toHaveClass(/held/);
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await expect(area(app)).not.toHaveClass(/held/);
    await page.keyboard.up("Space");
    await settle(app);
    expect(await scrolled(app)).toBe(before);
  });
});

test("a letra da ferramenta é letra dentro de um campo", async ({ app }) => {
  await app.launch({ documents });
  await app.page.keyboard.press("Control+f");
  await app.page.keyboard.type("hvz");
  await expect(app.page.getByRole("searchbox")).toHaveValue("hvz");
  await expect(area(app)).not.toHaveClass(/hand|picking/);
  await expectInUse(app, "Selecionar texto");
});

test("a mão é de cada aba", async ({ app }) => {
  await app.launch({ documents: [...documents, { name: "b.pdf", bytes: textPdf("B", 2) }] });
  await app.page.keyboard.press("h");
  await app.tab("relatorio.pdf").click();
  await expectInUse(app, "Selecionar texto");
  await app.tab("b.pdf").click();
  await expectInUse(app, "Mão");
});

test("o zoom por área enche a janela com o que foi marcado", async ({ app }) => {
  await app.launch({ documents });
  const { page } = app;
  await page.keyboard.press("Control+1");
  await settle(app);
  const before = await pageWidth(app);
  /** A fração da página que está em `x`, `y` da janela. */
  const at = (x: number, y: number): Promise<[number, number]> =>
    page.evaluate(
      ([left, top]) => {
        const sheet = document.elementFromPoint(left, top)?.closest(".page");
        const box = sheet?.getBoundingClientRect() ?? new DOMRect();
        return [(left - box.left) / box.width, (top - box.top) / box.height];
      },
      [x, y] as const,
    );
  const sheet = await pageAt(app, 1).boundingBox();
  if (!sheet) throw new Error("the page is not on screen");
  const wanted = await at(sheet.x + 300, sheet.y + 350);

  await page.keyboard.press("z");
  await expect(hint(app)).toContainText("Arraste sobre a área a ampliar");
  await drag(app, 1, [200, 300], [400, 400]);
  await expect(hint(app)).toHaveCount(0);
  await expect.poll(async () => (await pageWidth(app)) / before).toBeGreaterThan(3);
  await settle(app);
  const view = await area(app).boundingBox();
  if (!view) throw new Error("the document is not on screen");
  const now = await at(view.x + view.width / 2, view.y + view.height / 2);
  expect(now[0], "o meio da área está no meio da janela").toBeCloseTo(wanted[0], 1);
  expect(now[1]).toBeCloseTo(wanted[1], 1);
  expect(await selected(app)).toBe("");
});

test("o Esc desiste da área, e só dela", async ({ app }) => {
  await app.launch({ documents });
  const { page } = app;
  await page.keyboard.press("h");
  const width = await pageWidth(app);
  await page.keyboard.press("z");
  await expect(hint(app)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(hint(app)).toHaveCount(0);
  await expect(area(app)).not.toHaveClass(/picking/);
  await expectInUse(app, "Mão", "a mão, que estava por baixo, fica");
  expect(await pageWidth(app)).toBe(width);
});

test("trocar de aba no meio da escolha a encerra", async ({ app }) => {
  await app.launch({ documents: [...documents, { name: "b.pdf", bytes: textPdf("B", 2) }] });
  await app.page.keyboard.press("z");
  await expect(hint(app)).toBeVisible();
  await app.tab("relatorio.pdf").click();
  await app.tab("b.pdf").click();
  await expect(hint(app)).toHaveCount(0);
  await expect(area(app)).not.toHaveClass(/picking/);
});
