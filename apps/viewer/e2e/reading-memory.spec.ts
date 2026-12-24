// O que o app lembra de uma vez para outra: onde a leitura parou e as abas que estavam abertas.

import type { ReadingView } from "../src/ipc";
import type { ViewerApp } from "./app";
import { expect, test } from "./app";
import { buildPdf, type PageSpec, textPdf } from "./pdf";
import {
  area,
  chooseView,
  chooseZoom,
  goToPage,
  pageAt,
  pageField,
  readingPoint,
  settle,
} from "./view";

const view = (fields: Partial<ReadingView> = {}): ReadingView => ({
  page: 1,
  left: 0,
  top: 842,
  zoom: "auto",
  rotation: 0,
  scrollMode: "vertical",
  spreadMode: "none",
  sidebar: true,
  drawer: false,
  ...fields,
});

const activeTab = (app: ViewerApp) => app.page.locator(".tab.active .tab-name");

/** Os documentos cujos bytes a página já pediu. */
const requested = async (app: ViewerApp) =>
  (await app.calls("document_bytes")).map(({ args }) => args.documentId);

/** Espera a pausa em que a leitura é guardada, com a página `page` à vista. */
async function untilRemembered(app: ViewerApp, page: number): Promise<void> {
  await expect
    .poll(async () => {
      const last = (await app.calls("remember_view")).at(-1);
      return (last?.args.view as ReadingView | undefined)?.page;
    }, "a leitura parada é guardada")
    .toBe(page);
}

test("o documento reabre como foi deixado", async ({ app }) => {
  await app.launch({
    documents: [
      {
        name: "contrato.pdf",
        bytes: textPdf("Contrato", 8),
        view: view({ page: 5, top: 600, zoom: "1.5", rotation: 90, sidebar: false }),
      },
    ],
  });
  await expect(pageField(app)).toHaveValue("5");
  await expect(app.page.locator(".zoom-text")).toHaveText("150%");
  await expect(app.workspace).not.toHaveClass(/sidebar-open/);
  const landscape = await pageAt(app, 5).evaluate((page) => page.clientWidth > page.clientHeight);
  expect(landscape, "a página continua girada").toBe(true);
});

test("os modos de exibição também voltam", async ({ app }) => {
  await app.launch({
    documents: [
      {
        name: "contrato.pdf",
        bytes: textPdf("Contrato", 8),
        view: view({ page: 4, scrollMode: "wrapped", spreadMode: "odd" }),
      },
    ],
  });
  await expect(app.workspace.locator(".pdfViewer")).toHaveClass(/scrollWrapped/);
  await expect(app.workspace.locator(".spread").first().locator(".page")).toHaveCount(2);
});

for (const zoom of ["Ajustar à largura", "150%"]) {
  test(`a leitura guardada leva de volta ao mesmo ponto, com zoom ${zoom}`, async ({ app }) => {
    await app.launch({ documents: [{ name: "a.pdf", bytes: textPdf("A", 8) }] });
    await chooseZoom(app, zoom);
    await goToPage(app, 4);
    await area(app).evaluate((element) => element.scrollBy(0, 300));
    await settle(app);
    const before = await readingPoint(app);
    await untilRemembered(app, before.page);

    await app.page.reload();
    await app.waitForPage();
    await expect(pageField(app)).toHaveValue(String(before.page));
    await settle(app);
    const after = await readingPoint(app);
    expect(after.page).toBe(before.page);
    expect(after.down).toBeCloseTo(before.down, 2);
  });
}

test("a mudança de modo e do painel também é guardada", async ({ app }) => {
  await app.launch({ documents: [{ name: "a.pdf", bytes: textPdf("A", 4) }] });
  await chooseView(app, "Horizontal");
  await app.page.keyboard.press("F4");
  await expect
    .poll(async () => (await app.calls("remember_view")).at(-1)?.args.view)
    .toMatchObject({ scrollMode: "horizontal", spreadMode: "none", sidebar: false });
});

test("o painel que a janela estreita fechou não conta como escolha", async ({ app }) => {
  await app.page.setViewportSize({ width: 900, height: 700 });
  await app.launch({ documents: [{ name: "a.pdf", bytes: textPdf("A", 4) }] });
  await expect(app.workspace).not.toHaveClass(/sidebar-open/);
  await goToPage(app, 2);
  await untilRemembered(app, 2);
  expect((await app.calls("remember_view")).at(-1)?.args.view).toMatchObject({ sidebar: true });
});

test("com páginas de tamanhos diferentes, a volta também acerta o ponto", async ({ app }) => {
  const pages = Array.from(
    { length: 12 },
    (_, index): PageSpec => ({
      lines: [`Folha ${index + 1}`],
      size: index % 2 === 0 ? [400, 300] : [595, 1400],
    }),
  );
  await app.launch({
    documents: [{ name: "a.pdf", bytes: buildPdf({ pages }), view: view({ page: 10, top: 700 }) }],
  });
  await expect(pageField(app)).toHaveValue("10");
  await settle(app);
  const { page, down } = await readingPoint(app);
  expect(page).toBe(10);
  expect(down).toBeCloseTo(0.5, 1);
});

test("a página que não existe mais leva à última", async ({ app }) => {
  await app.launch({
    documents: [{ name: "a.pdf", bytes: textPdf("A", 3), view: view({ page: 40 }) }],
  });
  await expect(pageField(app)).toHaveValue("3");
});

test("ao abrir longe do começo, um aviso diz a página e leva ao início", async ({ app }) => {
  await app.launch({
    documents: [
      { name: "a.pdf", bytes: textPdf("A", 9), later: true, view: view({ page: 7 }) },
      { name: "b.pdf", bytes: textPdf("B", 9), later: true, view: view() },
    ],
  });
  await app.deliver("a.pdf");
  const notice = app.page.locator(".toast", { hasText: "Continuando da página 7." });
  await expect(notice).toBeVisible();
  await expect(area(app), "o aviso não tira o teclado do documento").toBeFocused();
  await notice.getByRole("button", { name: "Ir para o início" }).click();
  await expect(pageField(app)).toHaveValue("1");
  await app.page.keyboard.press("Alt+ArrowLeft");
  await expect(pageField(app), "e dá para voltar").toHaveValue("7");

  await app.deliver("b.pdf");
  await app.waitForPage();
  await expect(app.page.locator(".toast", { hasText: "Continuando" })).toHaveCount(0);
});

test("fechar a aba guarda a leitura sem esperar a pausa", async ({ app }) => {
  await app.launch({ documents: [{ name: "a.pdf", bytes: textPdf("A", 5) }] });
  await goToPage(app, 3);
  await app.page.keyboard.press("Control+w");
  await expect.poll(() => app.calls("close_document")).toHaveLength(1);
  const calls = await app.page.evaluate(() => window.ipcCalls);
  const last = calls
    .filter(({ command }) => /remember_view|close_document/.test(command))
    .slice(-2);
  expect(last.map(({ command }) => command)).toEqual(["remember_view", "close_document"]);
  expect(last[0]?.args.view).toMatchObject({ page: 3 });
});

const lastTime = [
  { name: "um.pdf", bytes: textPdf("Um", 3), waiting: true },
  { name: "dois.pdf", bytes: textPdf("Dois", 3), waiting: true, view: view({ page: 2 }) },
  { name: "tres.pdf", bytes: textPdf("Tres", 3), waiting: true },
];

test("as abas da última vez voltam, e só a que está à vista é lida", async ({ app }) => {
  await app.launch({ documents: lastTime, front: "dois.pdf" });
  await expect(app.page.locator(".tab .tab-name")).toHaveText(["um.pdf", "dois.pdf", "tres.pdf"]);
  await expect(activeTab(app)).toHaveText("dois.pdf");
  await expect(pageField(app)).toHaveValue("2");
  await expect(app.page.locator(".toast"), "voltar do mesmo jeito não pede aviso").toHaveCount(0);
  expect(await requested(app)).toEqual([2]);

  await app.tab("tres.pdf").click();
  await app.waitForPage();
  await app.tab("dois.pdf").click();
  await app.tab("tres.pdf").click();
  expect(await requested(app), "cada uma na sua vez, e uma vez só").toEqual([2, 3]);
});

test("o arquivo que não está à mão pode ser tentado de novo na aba dele", async ({ app }) => {
  await app.launch({
    documents: lastTime,
    front: "um.pdf",
    failures: { document_bytes: "location_unavailable" },
    waitForPage: false,
  });
  const alert = app.workspace.getByRole("alert");
  await expect(alert).toContainText("não responde");
  await app.page.evaluate(() => window.recoverRust("document_bytes"));
  await alert.getByRole("button", { name: "Tentar de novo" }).click();
  await app.waitForPage();
  await expect(app.workspace.getByText("Um, página 1")).toBeVisible();
  await expect(area(app)).toBeFocused();
});

test("depois de uma sessão que não terminou bem, as abas são oferecidas", async ({ app }) => {
  await app.launch({ documents: lastTime, interrupted: true });
  const offer = app.page.locator(".toast", { hasText: "não fechou direito" });
  await expect(offer).toBeVisible();
  await expect(app.page.locator(".tab")).toHaveCount(0);
  await offer.getByRole("button", { name: "Reabrir as 3 abas" }).click();
  await expect(activeTab(app)).toHaveText("tres.pdf");
  await app.waitForPage();
  await expect(app.page.locator(".tab")).toHaveCount(3);
  expect((await app.calls("restore_tabs")).map(({ args }) => args.accepted)).toEqual([true]);
  expect(await requested(app)).toEqual([3]);
});

test("fechar a oferta é dizer que não quer as abas", async ({ app }) => {
  await app.launch({ documents: lastTime, interrupted: true });
  const offer = app.page.locator(".toast", { hasText: "não fechou direito" });
  await offer.getByRole("button", { name: "Fechar aviso" }).click();
  await expect(offer).toHaveCount(0);
  expect((await app.calls("restore_tabs")).map(({ args }) => args.accepted)).toEqual([false]);
  await expect(app.page.locator(".tab")).toHaveCount(0);
});

test("limpar os recentes leva a oferta junto", async ({ app }) => {
  await app.launch({
    documents: lastTime,
    interrupted: true,
    recent: [{ name: "um.pdf", folder: "C:\\Documentos" }],
  });
  await expect(app.page.locator(".toast", { hasText: "não fechou direito" })).toBeVisible();
  await app.page.getByRole("button", { name: "Limpar" }).click();
  await expect(app.page.locator(".toast")).toHaveCount(0);
});

test("o Rust fica sabendo das abas e da ordem delas", async ({ app }) => {
  await app.launch({
    documents: [
      { name: "a.pdf", bytes: textPdf("A", 2) },
      { name: "b.pdf", bytes: textPdf("B", 2) },
    ],
  });
  await app.tab("a.pdf").click();
  await expect
    .poll(async () => (await app.calls("set_tabs")).at(-1)?.args.tabs)
    .toEqual({ order: [1, 2], active: 1 });
  await app.page.keyboard.press("Control+w");
  await expect
    .poll(async () => (await app.calls("set_tabs")).at(-1)?.args.tabs)
    .toEqual({ order: [2], active: 2 });
});

test.describe("o Rust fica sabendo que o documento não travou o app", () => {
  const shown = async (app: ViewerApp) =>
    (await app.calls("document_shown")).map(({ args }) => args.documentId);

  test("quando a página aparece, e também na aba que ficou atrás", async ({ app }) => {
    await app.launch({
      documents: [
        { name: "a.pdf", bytes: textPdf("A", 2) },
        { name: "b.pdf", bytes: textPdf("B", 2) },
      ],
    });
    await expect.poll(async () => (await shown(app)).sort()).toEqual([1, 2]);
  });

  test("quando o arquivo está danificado", async ({ app }) => {
    await app.launch({
      documents: [{ name: "a.pdf", bytes: Buffer.from("%PDF-1.7 nada") }],
      waitForPage: false,
    });
    await expect(app.workspace.getByRole("alert")).toBeVisible();
    await expect.poll(() => shown(app)).toEqual([1]);
  });
});

test.describe("nas Configurações", () => {
  test("desligar a memória desliga o que depende dela", async ({ app }) => {
    await app.launch({ recent: [{ name: "a.pdf", folder: "C:\\Documentos" }] });
    await expect(app.page.getByText("a.pdf")).toBeVisible();
    await app.page.keyboard.press("Control+,");
    const privacy = app.page.getByRole("region", { name: "Privacidade" });
    await expect(privacy.getByLabel("Continuar de onde parei")).toBeEnabled();
    await privacy.getByLabel("Lembrar os documentos abertos").uncheck();
    await expect(privacy.getByLabel("Continuar de onde parei")).toBeDisabled();
    await expect(privacy.getByLabel("Reabrir as abas ao iniciar")).toBeDisabled();
    await app.page.keyboard.press("Escape");
    await app.page.keyboard.press("Control+,");
    await expect(privacy.getByLabel("Reabrir as abas ao iniciar")).toBeDisabled();
    expect((await app.calls("update_settings")).map(({ args }) => args.changes)).toEqual([
      { privacy: { rememberDocuments: false } },
    ]);
  });

  test("apagar o histórico tira os recentes da tela inicial", async ({ app }) => {
    await app.launch({ recent: [{ name: "a.pdf", folder: "C:\\Documentos" }] });
    await expect(app.page.getByText("a.pdf")).toBeVisible();
    await app.page.keyboard.press("Control+,");
    await app.page.getByRole("button", { name: "Apagar o histórico de leitura" }).click();
    await expect(app.page.locator(".toast-success")).toContainText("apagado");
    await app.page.keyboard.press("Escape");
    await expect(app.page.getByText("a.pdf")).toHaveCount(0);
  });
});
