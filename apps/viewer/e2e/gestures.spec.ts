import type { ViewerApp } from "./app";
import { expect, test } from "./app";
import { textPdf } from "./pdf";
import { area, chooseView, chooseZoom, pageField, pageWidth, settle } from "./view";

const report = [{ name: "relatorio.pdf", bytes: textPdf("Relatório", 6) }];

interface PagePoint {
  page: string;
  across: number;
  down: number;
}

/** O ponto da página que está em `x`, `y` da janela. */
async function under(app: ViewerApp, x: number, y: number): Promise<PagePoint> {
  return app.page.evaluate(
    ([left, top]) => {
      const page = document.elementFromPoint(left, top)?.closest<HTMLElement>(".page");
      if (!page) throw new Error("o ponto não está sobre uma página");
      const box = page.getBoundingClientRect();
      return {
        page: page.dataset.pageNumber ?? "",
        across: (left - box.left) / box.width,
        down: (top - box.top) / box.height,
      };
    },
    [x, y] as const,
  );
}

/** Roda com `ctrlKey` sem a tecla apertada, que é como a pinça do touchpad chega. */
async function pinch(app: ViewerApp, x: number, y: number, deltas: number[]): Promise<void> {
  await app.page.evaluate(
    async ([left, top, steps]) => {
      const target = document.elementFromPoint(left, top);
      for (const deltaY of steps) {
        target?.dispatchEvent(
          new WheelEvent("wheel", {
            deltaY,
            ctrlKey: true,
            clientX: left,
            clientY: top,
            bubbles: true,
            cancelable: true,
          }),
        );
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    },
    [x, y, deltas] as const,
  );
}

test("a pinça amplia na proporção dos dedos, com o ponto sob o cursor parado", async ({ app }) => {
  await app.launch({ documents: report });
  // A página já passa da área: há para onde rolar nos dois eixos.
  await chooseZoom(app, "200%");
  await settle(app);
  await area(app).evaluate((element) => element.scrollTo(element.scrollLeft, 2700));
  await settle(app);
  const [x, y] = [620, 640];
  const before = await under(app, x, y);
  const width = await pageWidth(app, 2);
  // Quinze passos de 2: exp(30 / 100) = 1,35.
  await pinch(
    app,
    x,
    y,
    Array.from({ length: 15 }, () => -2),
  );
  await settle(app);
  expect((await pageWidth(app, 2)) / width).toBeCloseTo(1.35, 1);
  const after = await under(app, x, y);
  expect(after.page).toBe(before.page);
  expect(after.across).toBeCloseTo(before.across, 2);
  expect(after.down).toBeCloseTo(before.down, 2);
});

test("Ctrl com a roda amplia por dente e volta ao mesmo zoom", async ({ app }) => {
  await app.launch({ documents: report });
  // A página já passa da área: há para onde rolar nos dois eixos.
  await chooseZoom(app, "200%");
  await settle(app);
  await area(app).evaluate((element) => element.scrollTo(element.scrollLeft, 2700));
  await settle(app);
  const [x, y] = [560, 500];
  const before = await under(app, x, y);
  const width = await pageWidth(app, 2);
  await app.page.mouse.move(x, y);
  await app.page.keyboard.down("Control");
  await app.page.mouse.wheel(0, -100);
  await expect.poll(async () => (await pageWidth(app, 2)) / width).toBeCloseTo(1.1, 1);
  await settle(app);
  const after = await under(app, x, y);
  expect(after.across).toBeCloseTo(before.across, 2);
  expect(after.down).toBeCloseTo(before.down, 2);
  await app.page.mouse.wheel(0, 100);
  await app.page.keyboard.up("Control");
  await expect.poll(async () => (await pageWidth(app, 2)) / width).toBeCloseTo(1, 1);
});

test("dois dedos para o lado, com Ctrl, não mudam o zoom", async ({ app }) => {
  await app.launch({ documents: report });
  const width = await pageWidth(app);
  await app.page.mouse.move(600, 500);
  await app.page.keyboard.down("Control");
  await app.page.mouse.wheel(60, 0);
  await app.page.keyboard.up("Control");
  await settle(app);
  expect(await pageWidth(app)).toBe(width);
});

test("Shift com a roda anda para o lado quando a página não cabe na largura", async ({ app }) => {
  await app.launch({ documents: report });
  await chooseZoom(app, "300%");
  await settle(app);
  const before = await area(app).evaluate(({ scrollLeft, scrollTop }) => [scrollLeft, scrollTop]);
  await app.page.mouse.move(600, 500);
  await app.page.keyboard.down("Shift");
  await app.page.mouse.wheel(0, 100);
  await app.page.keyboard.up("Shift");
  await expect
    .poll(() => area(app).evaluate((element) => element.scrollLeft))
    .toBeGreaterThan((before[0] ?? 0) + 50);
  expect(await area(app).evaluate((element) => element.scrollTop)).toBe(before[1]);
});

test("com as páginas em fila horizontal, a roda anda na fila", async ({ app }) => {
  await app.launch({ documents: report });
  await chooseView(app, "Horizontal");
  await settle(app);
  await app.page.mouse.move(600, 500);
  await app.page.mouse.wheel(0, 400);
  await expect.poll(() => area(app).evaluate((element) => element.scrollLeft)).toBeGreaterThan(300);
  await app.page.mouse.wheel(0, 1200);
  await expect(pageField(app)).not.toHaveValue("1");
});

test("com uma página por vez, a roda vira a página na borda", async ({ app }) => {
  await app.launch({ documents: report });
  await chooseZoom(app, "Página inteira");
  await chooseView(app, "Uma página por vez");
  await settle(app);
  expect(await area(app).evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
  await app.page.mouse.move(600, 500);
  await app.page.mouse.wheel(0, 100);
  await expect(pageField(app)).toHaveValue("2");
  await app.page.waitForTimeout(300);
  await app.page.mouse.wheel(0, -100);
  await expect(pageField(app)).toHaveValue("1");
});

test.describe("na tela de toque", () => {
  test.use({ hasTouch: true });

  test("a pinça amplia o documento, com o ponto entre os dedos parado", async ({ app }) => {
    await app.launch({ documents: report });
    await chooseZoom(app, "200%");
    await settle(app);
    const [x, y] = [640, 500];
    const before = await under(app, x, y);
    const width = await pageWidth(app);
    const touch = await app.page.context().newCDPSession(app.page);
    const fingers = (gap: number) => [
      { x: x - gap, y, id: 0 },
      { x: x + gap, y, id: 1 },
    ];
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: fingers(100) });
    for (let gap = 105; gap <= 150; gap += 5) {
      await touch.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: fingers(gap),
      });
    }
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await settle(app);
    const grown = (await pageWidth(app)) / width;
    // Os primeiros milímetros só confirmam que é uma pinça.
    expect(grown).toBeGreaterThan(1.15);
    expect(grown).toBeLessThan(1.6);
    const after = await under(app, x, y);
    expect(after.across).toBeCloseTo(before.across, 1);
    expect(after.down).toBeCloseTo(before.down, 1);
  });
});
