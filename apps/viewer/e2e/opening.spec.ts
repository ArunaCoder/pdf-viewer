// Como o documento pede para ser aberto: ele escolhe o que se vê primeiro, e nada além disso.

import type { AttachmentListing, ReadingView } from "../src/ipc";
import { attachment, expect, type LaunchOptions, listing, test, type ViewerApp } from "./app";
import { buildPdf, textPdf } from "./pdf";
import { divide, reading } from "./split";
import { area, chooseZoom, goToPage, pageAt, pageField, settle } from "./view";

const PORTFOLIO = {
  portfolio: true,
  openPanel: true,
  initialId: 3,
  attachments: [
    attachment({ id: 1, name: "leia-me.txt" }),
    attachment({ id: 2, name: "contrato.pdf", kind: "pdf", folder: ["Contratos"] }),
    attachment({ id: 3, name: "aditivo.pdf", kind: "pdf", folder: ["Contratos", "2023"] }),
  ],
} satisfies Partial<AttachmentListing>;

/** Como a pessoa deixou o documento, com tudo no padrão. */
const LEFT: ReadingView = {
  page: 1,
  left: 0,
  top: 842,
  zoom: "auto",
  rotation: 0,
  scrollMode: "vertical",
  spreadMode: "none",
  sidebar: true,
  drawer: false,
};

const drawer = (app: ViewerApp) => app.workspace.getByRole("complementary", { name: "Anexos" });

/** Os pedidos ao Rust que entregariam um arquivo, um link ou uma impressão. */
const deliveries = async (app: ViewerApp) =>
  (await app.page.evaluate(() => window.ipcCalls.map(({ command }) => command))).filter((command) =>
    /attachment|external|save|print/.test(command.replace("list_attachments", "")),
  );

async function openPortfolio(app: ViewerApp, options: LaunchOptions = {}): Promise<void> {
  const file = { name: "autos.pdf", bytes: textPdf("Capa", 1), listing: listing(PORTFOLIO) };
  await app.launch({ documents: [file], ...options });
}

test("o portfólio abre nos arquivos, com as pastas e o inicial em destaque", async ({ app }) => {
  await openPortfolio(app);
  await expect(drawer(app)).toBeInViewport();
  await expect(drawer(app)).toContainText("Este PDF é um portfólio");
  await expect(drawer(app).locator(".folder-name")).toHaveText(["Contratos", "Contratos › 2023"]);
  await expect(drawer(app).locator(".attachment.revealed .attachment-name")).toHaveText(
    "aditivo.pdf",
  );
  await expect(area(app), "o foco continua no documento").toBeFocused();
  await expect(
    app.workspace.getByText("O documento abriu o painel de anexos, com 3 arquivos."),
  ).toHaveAttribute("role", "status");
  await expect(app.page.locator(".toast"), "o convite para abrir o painel sobra").toHaveCount(0);
  expect(await deliveries(app), "mostrar o inicial não o abre").toEqual([]);
});

test("o documento que pede o painel e não tem anexos não o abre vazio", async ({ app }) => {
  await app.launch({
    documents: [
      { name: "a.pdf", bytes: textPdf("A", 1), listing: listing({ openPanel: true }) },
      { name: "b.pdf", bytes: textPdf("B", 1), listing: listing(PORTFOLIO) },
    ],
  });
  // O segundo documento abre o dele: quando isso acontece, a lista do primeiro já chegou.
  await expect(drawer(app)).toBeInViewport();
  await app.page.getByRole("tab", { name: "a.pdf" }).click();
  await settle(app);
  await expect(drawer(app)).toBeHidden();
});

test("o painel deixado aberto volta aberto, sem o documento pedir", async ({ app }) => {
  await app.launch({
    documents: [
      {
        name: "contrato.pdf",
        bytes: textPdf("Contrato", 2),
        listing: listing({ attachments: [attachment()] }),
        view: { ...LEFT, drawer: true },
      },
    ],
  });
  await expect(drawer(app).getByRole("button", { name: "nota.xml", exact: true })).toBeVisible();
  await expect(app.page.locator(".toast")).toHaveCount(0);
});

test("o painel que a pessoa fechou não se abre de novo a pedido do documento", async ({ app }) => {
  await openPortfolio(app);
  await drawer(app).getByRole("button", { name: "Fechar painel" }).click();
  await expect
    .poll(async () => (await app.calls("remember_view")).at(-1)?.args.view)
    .toMatchObject({ drawer: false });
  await app.page.reload();
  await app.waitForPage();
  await expect(app.page.locator(".attachments-button .badge")).toHaveText("3");
  await expect(app.page.locator(".drawer")).toBeHidden();
});

test("quem fecha o painel antes de a lista chegar não o vê se abrir", async ({ app }) => {
  await openPortfolio(app, { delays: { list_attachments: 1500 } });
  await app.page.keyboard.press("Control+Shift+A");
  await expect(drawer(app)).toContainText("Lendo anexos…");
  await app.page.keyboard.press("Control+Shift+A");
  await expect(app.page.locator(".attachments-button .badge")).toHaveText("3");
  await expect(app.page.locator(".drawer")).toBeHidden();
});

test("na primeira vez, valem as páginas lado a lado e a página que o documento pede", async ({
  app,
}) => {
  const bytes = textPdf("Livro", 9, { pageLayout: "TwoPageRight", openAction: { page: 6 } });
  await app.launch({ documents: [{ name: "livro.pdf", bytes }] });
  await expect(pageField(app)).toHaveValue("6");
  const spreads = app.workspace.locator(".spread");
  await expect(spreads.first().locator(".page"), "a capa sozinha").toHaveCount(1);
  await expect(spreads.nth(1).locator(".page")).toHaveCount(2);
  await settle(app);
  const { zoomed, down } = await pageAt(app, 6).evaluate((page) => {
    const box = page.getBoundingClientRect();
    const top = page.closest(".viewer-container")?.getBoundingClientRect().top ?? 0;
    return { zoomed: box.width > window.innerWidth, down: box.top - top };
  });
  expect(zoomed, "o zoom que ele pede não vale").toBe(false);
  expect(Math.abs(down), "no alto da página").toBeLessThan(20);
});

test("no documento já lido, vale como ele foi deixado", async ({ app }) => {
  const bytes = textPdf("Livro", 9, { pageLayout: "TwoPageRight", openAction: { page: 6 } });
  await app.launch({ documents: [{ name: "livro.pdf", bytes, view: { ...LEFT, page: 3 } }] });
  await expect(pageField(app)).toHaveValue("3");
  await expect(app.workspace.locator(".spread")).toHaveCount(0);
});

for (const [what, openAction] of [
  ["imprimir", "<< /S /Named /N /Print >>"],
  ["seguir um link", "<< /S /URI /URI (https://exemplo.com.br/) >>"],
  ["rodar um script", "<< /S /JavaScript /JS (app.alert\\(1\\)) >>"],
] as const) {
  test(`o documento que manda ${what} ao abrir não consegue`, async ({ app }) => {
    const bytes = textPdf("Ofício", 2, { openAction, pageMode: "FullScreen" });
    await app.launch({ documents: [{ name: "oficio.pdf", bytes, listing: listing() }] });
    await expect(app.page.locator(".attachments-button")).toBeVisible();
    await settle(app);
    expect(await deliveries(app)).toEqual([]);
    await expect(app.page.getByRole("dialog")).toHaveCount(0);
    expect(await app.page.evaluate(() => document.fullscreenElement)).toBeNull();
    await expect(pageField(app)).toHaveValue("1");
  });
}

test.describe("o começo do documento", () => {
  /** Quanto se vê da área acima da primeira página, e abaixo dela, quando ela cabe inteira. */
  const margins = async (app: ViewerApp, within = area(app)) => {
    await settle(app, within);
    return within.evaluate((element) => {
      const sheet = element.querySelector(".page")?.getBoundingClientRect() ?? new DOMRect();
      const top = element.getBoundingClientRect().top + element.clientTop;
      return { above: sheet.top - top, below: top + element.clientHeight - sheet.bottom };
    });
  };
  /** A folga de cima inteira: a do documento e a da página, em `viewer.css`. */
  const GAP = 40;

  test("aparece com a folga de cima, e o Home volta a ela", async ({ app }) => {
    await app.launch({ documents: [{ name: "a.pdf", bytes: textPdf("A", 6) }] });
    expect((await margins(app)).above).toBeCloseTo(GAP, 0);
    await app.page.keyboard.press("n");
    await expect(pageField(app)).toHaveValue("2");
    await app.page.keyboard.press("p");
    expect((await margins(app)).above, "a página anterior é a primeira").toBeCloseTo(GAP, 0);
    await app.page.keyboard.press("End");
    await app.page.keyboard.press("Home");
    await expect(pageField(app)).toHaveValue("1");
    expect((await margins(app)).above).toBeCloseTo(GAP, 0);
  });

  test("também lado a lado e no documento de uma página", async ({ app }) => {
    await app.launch({
      documents: [
        { name: "a.pdf", bytes: textPdf("A", 1) },
        { name: "b.pdf", bytes: textPdf("B", 5) },
      ],
      settings: { reading: { spreadMode: "odd" } },
    });
    expect((await margins(app)).above).toBeCloseTo(GAP, 0);
    await app.tab("a.pdf").click();
    await app.waitForPage();
    expect((await margins(app)).above, "a que carregou atrás da outra").toBeCloseTo(GAP, 0);
  });

  test("com a página inteira pedida, ela aparece inteira, no meio da área", async ({ app }) => {
    const wide = buildPdf({ pages: [{ size: [900, 500] }, { size: [900, 500] }] });
    await app.launch({
      documents: [
        { name: "a.pdf", bytes: textPdf("A", 1) },
        { name: "b.pdf", bytes: wide },
      ],
      settings: { reading: { zoom: "page-fit" } },
    });
    await app.tab("a.pdf").click();
    await app.waitForPage();
    const { above, below } = await margins(app);
    expect(above).toBeGreaterThan(0);
    expect(above).toBeCloseTo(below, -1);
    expect(below, "nada se corta embaixo").toBeGreaterThanOrEqual(0);

    await chooseZoom(app, "Ajustar à largura");
    expect((await margins(app)).above, "e a folga volta com a largura").toBeCloseTo(GAP, 0);
  });

  test("continua à vista quando a tela se divide", async ({ app }) => {
    const documents = ["a.pdf", "b.pdf"].map((name) => ({ name, bytes: textPdf(name, 5) }));
    await app.launch({ documents });
    await divide(app);
    for (const { name } of documents) {
      expect((await margins(app, reading(app, name))).above, name).toBeCloseTo(GAP, 0);
    }
  });

  test("quem deixou o documento no começo o reabre nele, e quem o deixou adiante, lá", async ({
    app,
  }) => {
    await app.launch({ documents: [{ name: "a.pdf", bytes: textPdf("A", 6) }] });
    const saved = async () =>
      (await app.calls("remember_view")).at(-1)?.args.view as ReadingView | undefined;
    await expect.poll(async () => (await saved())?.page).toBe(1);
    const start = (await saved())?.top ?? 0;
    await app.page.reload();
    await app.waitForPage();
    expect((await margins(app)).above).toBeCloseTo(GAP, 0);

    await area(app).evaluate((element) => element.scrollBy(0, 25));
    await expect.poll(async () => (await saved())?.top ?? start).toBeLessThan(start);
    await app.page.reload();
    await app.waitForPage();
    expect((await margins(app)).above, "a folga pela metade").toBeCloseTo(GAP - 25, 0);

    await goToPage(app, 3);
    await expect.poll(async () => (await saved())?.page).toBe(3);
    await app.page.reload();
    await app.waitForPage();
    await expect(pageField(app)).toHaveValue("3");
  });
});
