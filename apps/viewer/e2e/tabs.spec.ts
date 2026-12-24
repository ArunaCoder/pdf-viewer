import { expect, test } from "./app";
import { textPdf } from "./pdf";
import {
  area,
  chooseZoom,
  expectFittedWidth,
  goToPage,
  pageAt,
  pageField,
  pageWidth,
  readingPoint,
  settle,
} from "./view";

const two = [
  { name: "primeiro.pdf", bytes: textPdf("Primeiro", 6) },
  { name: "segundo.pdf", bytes: textPdf("Segundo", 6) },
];

test("a aba aberta em segundo plano aparece desenhada e com zoom ao ser escolhida", async ({
  app,
}) => {
  await app.launch({ documents: two });
  await app.tab("primeiro.pdf").click();
  await app.waitForPage();
  await expect(app.workspace.getByText("Primeiro, página 1")).toBeVisible();
  expect(await pageWidth(app)).toBeGreaterThan(400);
  await expect(app.page.locator(".zoom-text")).toHaveText("125%");
});

test("a aba oculta acompanha a janela que mudou de tamanho, sem perder a posição", async ({
  app,
}) => {
  await app.launch({ documents: two });
  await chooseZoom(app, "Ajustar à largura");
  await area(app).evaluate((element) => element.scrollTo(0, element.scrollHeight * 0.55));
  await settle(app);
  const before = await readingPoint(app);
  await app.tab("primeiro.pdf").click();
  await app.waitForPage();
  await app.page.setViewportSize({ width: 900, height: 700 });
  await app.tab("segundo.pdf").click();
  await expectFittedWidth(app, before.page);
  await settle(app);
  const after = await readingPoint(app);
  expect(after.page).toBe(before.page);
  expect(after.down).toBeCloseTo(before.down, 1);
});

test("trocar de aba e voltar não tira a leitura do lugar", async ({ app }) => {
  await app.launch({ documents: two });
  await goToPage(app, 4);
  await area(app).evaluate((element) => element.scrollBy(0, 300));
  await settle(app);
  const before = await area(app).evaluate((element) => element.scrollTop);
  await app.tab("primeiro.pdf").click();
  await app.waitForPage();
  await app.tab("segundo.pdf").click();
  await expect(pageAt(app, 4).locator("canvas")).toBeVisible();
  await expect(pageField(app)).toHaveValue("4");
  expect(await area(app).evaluate((element) => element.scrollTop)).toBeCloseTo(before, 0);
});

test("a aba continua a mesma enquanto o documento muda, e o foco nela não se perde", async ({
  app,
}) => {
  await app.launch({ documents: two });
  const tab = app.tab("segundo.pdf");
  await tab.evaluate((element) => {
    element.dataset.original = "sim";
  });
  await tab.focus();
  await area(app).evaluate((element) => element.scrollTo(0, element.scrollHeight));
  await expect(pageField(app)).toHaveValue("6");
  await expect(tab).toHaveAttribute("data-original", "sim");
  await expect(tab).toBeFocused();
});

test("com espaço de sobra, o nome do documento aparece inteiro na aba", async ({ app }) => {
  await app.launch({ documents: two });
  for (const { name } of two) {
    const cut = await app
      .tab(name)
      .locator(".tab-name")
      .evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(cut, name).toBe(0);
  }
});

test("as abas se usam pelo teclado", async ({ app }) => {
  await app.launch({ documents: two });
  await app.tab("segundo.pdf").focus();
  await app.page.keyboard.press("ArrowLeft");
  await expect(app.tab("primeiro.pdf")).toBeFocused();
  await app.page.keyboard.press("Enter");
  await expect(app.tab("primeiro.pdf")).toHaveAttribute("aria-selected", "true");
  await expect(app.workspace.getByText("Primeiro, página 1")).toBeVisible();
  await app.tab("primeiro.pdf").focus();
  await app.page.keyboard.press("Delete");
  await expect(app.tab("primeiro.pdf")).toHaveCount(0);
  await expect(app.tab("segundo.pdf")).toHaveAttribute("aria-selected", "true");
});

test("fechar pelo teclado uma aba que não é a ativa deixa o foco na faixa de abas", async ({
  app,
}) => {
  await app.launch({ documents: two });
  await app.tab("primeiro.pdf").focus();
  await app.page.keyboard.press("Delete");
  await expect(app.tab("primeiro.pdf")).toHaveCount(0);
  await expect(app.tab("segundo.pdf")).toBeFocused();
});

test("o menu aberto não sobrevive à troca de aba", async ({ app }) => {
  await app.launch({
    documents: [
      { name: "um.pdf", bytes: textPdf("Um", 2) },
      { name: "dois.pdf", bytes: textPdf("Dois", 2) },
    ],
  });
  const more = app.page.getByRole("button", { name: "Mais opções" });
  await more.click();
  await expect(app.page.getByRole("menu")).toBeVisible();
  await more.click();
  await expect(app.page.getByRole("menu"), "o botão fecha o que abriu").toHaveCount(0);
  await more.click();
  await app.page.keyboard.press("Control+Tab");
  await expect(app.page.locator(".tab.active")).toContainText("um.pdf");
  await expect(app.page.getByRole("menu")).toHaveCount(0);
});

test("fechar o documento no instante em que ele carrega não deixa erro para trás", async ({
  app,
}) => {
  await app.launch({
    documents: [...two, { name: "a.pdf", bytes: textPdf("A", 200), later: true }],
  });
  await app.page.evaluate(() => {
    let loading = false;
    new MutationObserver((_, observer) => {
      const note = document.querySelector(".workspace.active .load-note");
      loading ||= note !== null;
      if (note || !loading) return;
      observer.disconnect();
      document.querySelector<HTMLElement>(".tab.active .tab-close")?.click();
    }).observe(document.body, { childList: true, subtree: true });
  });
  await app.deliver("a.pdf");
  await expect(app.page.locator(".tab")).toHaveCount(2);
  await app.page.waitForTimeout(500);
});
