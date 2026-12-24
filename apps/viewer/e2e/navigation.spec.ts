import type { ViewerApp } from "./app";
import { expect, test } from "./app";
import { buildPdf, textPdf } from "./pdf";
import { area, goToPage, pageAt, pageField, readingPoint, settle } from "./view";

const LINK = { x: 60, y: 60, width: 300, height: 40 };

function linked() {
  const pages = Array.from({ length: 12 }, (_, index) => ({
    lines: [`Página ${index + 1}`],
    links: index === 1 ? [{ rect: LINK, page: 9 }] : [],
  }));
  return [
    {
      name: "manual.pdf",
      bytes: buildPdf({
        pages,
        outline: [
          { title: "Introdução", page: 1 },
          { title: "Capítulo final", page: 11, children: [{ title: "Seção interna", page: 12 }] },
        ],
      }),
    },
  ];
}

/** Rola até um ponto da página 2 em que o link aparece e devolve o ponto de leitura. */
async function readSecondPage(app: ViewerApp): Promise<{ page: number; down: number }> {
  await pageAt(app, 2).evaluate((element) => {
    const scroller = element.closest(".viewer-container");
    const box = element.getBoundingClientRect();
    scroller?.scrollBy(0, box.top - scroller.getBoundingClientRect().top + box.height * 0.4);
  });
  await settle(app);
  return readingPoint(app);
}

async function expectBackAt(app: ViewerApp, point: { page: number; down: number }): Promise<void> {
  await expect(async () => {
    const now = await readingPoint(app);
    expect(now.page).toBe(point.page);
    expect(now.down).toBeCloseTo(point.down, 1);
  }).toPass();
}

test("Alt com as setas volta ao ponto de onde o link saiu, e avança de novo", async ({ app }) => {
  await app.launch({ documents: linked() });
  const before = await readSecondPage(app);
  await pageAt(app, 2).locator(".linkAnnotation a").click();
  await expect(pageField(app)).toHaveValue("9");
  await app.page.keyboard.press("Alt+ArrowLeft");
  await expectBackAt(app, before);
  await app.page.keyboard.press("Alt+ArrowRight");
  await expect(pageField(app)).toHaveValue("9");
});

test("depois de um link, o foco vai ao texto da página de destino", async ({ app }) => {
  await app.launch({ documents: linked() });
  await readSecondPage(app);
  await pageAt(app, 2).locator(".linkAnnotation a").click();
  await expect(pageAt(app, 9).locator(".textLayer")).toBeFocused();
});

test("o sumário e a ida a uma página também têm volta, na ordem", async ({ app }) => {
  await app.launch({ documents: linked() });
  await app.page.getByRole("tab", { name: "Sumário" }).click();
  await app.page.getByRole("treeitem", { name: "Capítulo final" }).click();
  await expect(pageField(app)).toHaveValue("11");
  await goToPage(app, 5);
  await expect(pageField(app)).toHaveValue("5");
  await app.page.keyboard.press("Alt+ArrowLeft");
  await expect(pageField(app)).toHaveValue("11");
  await app.page.keyboard.press("Alt+ArrowLeft");
  await expect(pageField(app)).toHaveValue("1");
  // Não há mais para onde voltar.
  await app.page.keyboard.press("Alt+ArrowLeft");
  await expect(pageField(app)).toHaveValue("1");
});

test("os botões laterais do mouse voltam e avançam", async ({ app }) => {
  await app.launch({ documents: linked() });
  await goToPage(app, 7);
  await expect(pageField(app)).toHaveValue("7");
  await settle(app);
  await area(app).dispatchEvent("mouseup", { button: 3 });
  await expect(pageField(app)).toHaveValue("1");
  await area(app).dispatchEvent("mouseup", { button: 4 });
  await expect(pageField(app)).toHaveValue("7");
});

test("a volta devolve o zoom em que se lia", async ({ app }) => {
  await app.launch({ documents: linked() });
  await app.page.keyboard.press("Control+0");
  await settle(app);
  const zoom = await app.page.locator(".zoom-text").textContent();
  await goToPage(app, 7);
  await app.page.keyboard.press("Control+-");
  await expect(app.page.locator(".zoom-text")).not.toHaveText(zoom ?? "");
  await app.page.keyboard.press("Alt+ArrowLeft");
  await expect(app.page.locator(".zoom-text")).toHaveText(zoom ?? "");
  await expect(pageField(app)).toHaveValue("1");
});

test("cada aba tem o próprio histórico", async ({ app }) => {
  await app.launch({
    documents: [{ name: "outro.pdf", bytes: textPdf("Outro", 5) }, ...linked()],
  });
  await goToPage(app, 7);
  await expect(pageField(app)).toHaveValue("7");
  await app.tab("outro.pdf").click();
  await app.waitForPage();
  await goToPage(app, 3);
  await expect(pageField(app)).toHaveValue("3");
  await app.page.keyboard.press("Alt+ArrowLeft");
  await expect(pageField(app)).toHaveValue("1");
  await app.page.keyboard.press("Alt+ArrowLeft");
  await expect(pageField(app)).toHaveValue("1");
  await app.tab("manual.pdf").click();
  await expect(pageField(app)).toHaveValue("7");
});
