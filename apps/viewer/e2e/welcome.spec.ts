import { expect, test, type ViewerApp } from "./app";
import { textPdf } from "./pdf";

const recent = ["contrato.pdf", "ata.pdf", "edital.pdf"].map((name) => ({
  name,
  folder: "C:\\Documentos",
}));
const item = (app: ViewerApp, name: string) => app.page.locator(".recent-item", { hasText: name });
const openButton = (app: ViewerApp) =>
  app.page.getByRole("button", { name: "Abrir PDF", exact: true });

test("sem documento, a tela inicial ocupa a janela e mostra abrir e recentes", async ({ app }) => {
  await app.launch({ recent: [{ name: "contrato.pdf", folder: "C:\\Documentos" }] });
  const viewport = app.page.viewportSize();
  const stage = await app.page.locator(".stage").boundingBox();
  expect(stage?.height, "a área principal vai da barra de abas ao fim da janela").toBeGreaterThan(
    (viewport?.height ?? 0) * 0.8,
  );
  await expect(openButton(app)).toBeInViewport();
  await expect(app.page.getByRole("button", { name: /contrato\.pdf/ })).toBeInViewport();
});

test("com documento, a barra aparece e a primeira página é desenhada", async ({ app }) => {
  await app.launch({ documents: [{ name: "relatorio.pdf", bytes: textPdf("Relatório", 3) }] });
  await expect(app.page.getByRole("toolbar", { name: "Documento" })).toBeVisible();
  await expect(app.workspace.getByText("Relatório, página 1")).toBeVisible();
  await expect(app.page.locator(".page-total")).toHaveText("de 3");
});

test("na menor janela, os recentes já aparecem sem rolar", async ({ app }) => {
  await app.page.setViewportSize({ width: 720, height: 480 });
  await app.launch({ recent });
  await expect(openButton(app)).toBeInViewport({ ratio: 1 });
  for (const { name } of recent) await expect(item(app, name)).toBeInViewport({ ratio: 1 });
  const overflow = await app.page
    .locator(".welcome")
    .evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(overflow, "nada passa da largura da janela").toBe(0);
});

test("na menor janela, a primeira tela do app cabe inteira", async ({ app }) => {
  await app.page.setViewportSize({ width: 720, height: 480 });
  await app.launch();
  await expect(app.page.locator(".feature-chips")).toBeInViewport({ ratio: 1 });
  await expect(openButton(app)).toBeInViewport({ ratio: 1 });
});

test("sem documento aberto, juntar PDFs está na tela inicial", async ({ app }) => {
  await app.page.setViewportSize({ width: 720, height: 480 });
  await app.launch({ recent });
  const join = app.page.getByRole("button", { name: "Juntar PDFs" });
  await expect(join).toBeInViewport({ ratio: 1 });
  await join.click();
  await expect(app.page.getByRole("dialog", { name: "Juntar PDFs" })).toBeVisible();
});

test("a pasta comprida encolhe, e o motivo de não abrir aparece inteiro", async ({ app }) => {
  await app.page.setViewportSize({ width: 720, height: 480 });
  const folder = `C:\\${"Processos administrativos ".repeat(8)}`;
  await app.launch({ recent: [{ name: "a.pdf", folder, state: "unreachable" }] });
  const state = app.page.locator(".recent-state");
  await expect(state).toContainText("a unidade ou a rede está fora do ar");
  const inside = await state.evaluate((element) => {
    const button = element.closest(".recent-item")?.getBoundingClientRect();
    return element.getBoundingClientRect().right <= (button?.right ?? 0);
  });
  expect(inside).toBe(true);
});

test("a lista de recentes se usa pelo teclado", async ({ app }) => {
  await app.launch({
    documents: [{ name: "edital.pdf", bytes: textPdf("Edital", 2), later: true }],
    recent,
  });
  await expect(item(app, "contrato.pdf")).toBeVisible();
  const { keyboard } = app.page;
  await keyboard.press("ArrowDown");
  await expect(item(app, "contrato.pdf"), "a seta entra na lista").toBeFocused();
  await keyboard.press("ArrowUp");
  await expect(item(app, "contrato.pdf"), "e para nas pontas").toBeFocused();
  await keyboard.press("End");
  await expect(item(app, "edital.pdf")).toBeFocused();
  await keyboard.press("ArrowUp");
  await expect(item(app, "ata.pdf")).toBeFocused();

  await keyboard.press("Shift+Tab");
  await keyboard.press("Tab");
  await expect(item(app, "ata.pdf"), "a lista é uma parada só, e lembra o item").toBeFocused();

  await keyboard.press("Delete");
  await expect(item(app, "ata.pdf")).toHaveCount(0);
  await expect(item(app, "edital.pdf"), "o foco vai ao que tomou o lugar").toBeFocused();
  expect((await app.calls("remove_recent")).map(({ args }) => args)).toEqual([{ recentId: 2 }]);

  await keyboard.press("Enter");
  await app.waitForPage();
  await expect(app.page.locator(".tab.active .tab-name")).toHaveText("edital.pdf");
});

test("o recente que não abre deixa o foco nele", async ({ app }) => {
  await app.launch({
    recent: [...recent, { name: "sumiu.pdf", folder: "C:\\Documentos", state: "missing" }],
  });
  await item(app, "sumiu.pdf").focus();
  await app.page.keyboard.press("Enter");
  await expect(app.page.locator(".toast-error")).toBeVisible();
  await expect(item(app, "sumiu.pdf")).toBeFocused();
});

test("com a memória desligada, a tela diz por que não há recentes", async ({ app }) => {
  await app.launch({ settings: { privacy: { rememberDocuments: false } } });
  await expect(app.page.getByText(/a lista está desligada nas Configurações/)).toBeVisible();
});
