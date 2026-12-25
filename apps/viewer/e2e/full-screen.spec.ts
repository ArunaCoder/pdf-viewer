// A tela cheia: só o documento, com as barras a um movimento de distância, e tudo de volta
// como estava depois dela.

import { bar } from "./annotating";
import { attachment, expect, listing, test, type ViewerApp } from "./app";
import { buildPdf, textPdf } from "./pdf";
import { area, chooseZoom, goToPage, pageAt, pageField, settle } from "./view";

const documents = [{ name: "relatorio.pdf", bytes: textPdf("Relatório", 6) }];

const topbar = (app: ViewerApp) => app.page.locator(".topbar");
const toolbar = (app: ViewerApp) => app.page.locator(".toolbar");
const glance = (app: ViewerApp) => app.page.locator(".glance");
const shell = (app: ViewerApp) => app.page.locator(".shell");

/** O que o app pediu à janela, na ordem. */
const asked = async (app: ViewerApp) =>
  (await app.calls("plugin:window|set_fullscreen")).map(({ args }) => args.value);

async function enter(app: ViewerApp): Promise<void> {
  await app.page.mouse.move(700, 500);
  await app.page.keyboard.press("F11");
  await expect(shell(app)).toHaveClass(/immersive/);
  await expect(topbar(app)).not.toBeInViewport();
  await expect(toolbar(app)).not.toBeInViewport();
}

test("o F11 deixa só o documento, e o Esc devolve tudo como estava", async ({ app }) => {
  await app.launch({ documents });
  await expect(app.workspace).toHaveClass(/sidebar-open/);
  await enter(app);
  await expect(app.workspace.locator(".sidebar-root")).toBeHidden();
  await expect
    .poll(() => area(app).evaluate((node) => node.getBoundingClientRect().toJSON()))
    .toMatchObject({ top: 0, left: 0, ...app.page.viewportSize() });
  await expect(area(app), "as teclas de leitura continuam no documento").toBeFocused();
  await expect(glance(app)).toContainText("Esc sai");
  await expect(app.page.getByRole("status").filter({ hasText: "Esc sai" })).toHaveCount(1);

  await app.page.keyboard.press("Escape");
  await expect(shell(app)).not.toHaveClass(/immersive/);
  await expect(topbar(app)).toBeInViewport({ ratio: 1 });
  await expect(app.workspace.locator(".sidebar-root")).toBeVisible();
  expect(await asked(app)).toEqual([true, false]);
});

test("na janela estreita, o aviso não cobre a frase que diz como sair", async ({ app }) => {
  await app.page.setViewportSize({ width: 720, height: 600 });
  await app.launch({
    documents: [
      {
        name: "contrato.pdf",
        bytes: textPdf("Contrato", 3),
        listing: listing({ attachments: [attachment()] }),
      },
    ],
  });
  await expect(app.page.locator(".toast")).toBeVisible();
  await app.page.keyboard.press("F11");
  await expect(glance(app)).toHaveClass(/shown/);
  const gap = await app.page.evaluate(() => {
    const top = (document.querySelector(".glance") as HTMLElement).getBoundingClientRect().top;
    const toast = document.querySelector(".toast") as HTMLElement;
    return top - toast.getBoundingClientRect().bottom;
  });
  expect(gap).toBeGreaterThanOrEqual(0);
});

test("a barra volta com o mouse no alto da tela, e a página não se move", async ({ app }) => {
  await app.launch({ documents });
  await enter(app);
  await settle(app);
  const before = await pageAt(app, 1).boundingBox();
  await app.page.mouse.move(700, 1);
  await expect(topbar(app)).toBeInViewport({ ratio: 1 });
  await expect(toolbar(app)).toBeInViewport({ ratio: 1 });
  expect(await pageAt(app, 1).boundingBox()).toEqual(before);

  // Com um menu dela aberto, a barra fica, mesmo com o ponteiro longe.
  await app.page.getByRole("button", { name: "Modo de página" }).click();
  await app.page.mouse.move(700, 700);
  await app.page.waitForTimeout(900);
  await expect(toolbar(app)).toBeInViewport({ ratio: 1 });
  await app.page.keyboard.press("Escape");
  await area(app).focus();
  await expect(toolbar(app)).not.toBeInViewport();
});

test("o teclado também chama a barra, e o Esc desfaz uma coisa por vez", async ({ app }) => {
  await app.launch({ documents });
  const { page } = app;
  await enter(app);
  await page.keyboard.press("h");
  await page.keyboard.press("Control+f");
  await expect(page.getByRole("searchbox")).toBeFocused();
  await expect(toolbar(app)).toBeInViewport({ ratio: 1 });
  await page.keyboard.type("Relatório");
  await expect(page.locator(".search-count")).toHaveText("1 de 6");

  const next = page.getByRole("button", { name: "Próxima página" });
  await next.focus();
  await page.keyboard.press("Escape");
  await expect(area(app), "a mão é a primeira a sair").not.toHaveClass(/hand/);
  await expect(next).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(area(app), "depois, o foco deixa a barra").toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("searchbox"), "e a busca se encerra").toHaveValue("");
  await expect(shell(app)).toHaveClass(/immersive/);
  await page.keyboard.press("Escape");
  await expect(shell(app), "e só então a tela cheia").not.toHaveClass(/immersive/);
});

test("fechar um diálogo, a cópia ou a anotação com o Esc não sai da tela cheia", async ({
  app,
}) => {
  await app.launch({ documents });
  const { page } = app;
  await enter(app);
  await page.keyboard.press("Control+d");
  await expect(page.getByRole("dialog", { name: "Propriedades" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(shell(app)).toHaveClass(/immersive/);

  await page.keyboard.press("Control+e");
  await expect(bar(app)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(shell(app)).toHaveClass(/immersive/);
  await area(app).focus();
  if (await bar(app).isVisible()) await page.keyboard.press("Escape");
  await expect(bar(app)).toBeHidden();
  await expect(shell(app)).toHaveClass(/immersive/);

  await page.keyboard.press("z");
  await expect(app.workspace.locator(".area-hint")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(app.workspace.locator(".area-hint")).toHaveCount(0);
  await expect(shell(app)).toHaveClass(/immersive/);
});

test("a página e o zoom aparecem quando mudam, e somem sozinhos", async ({ app }) => {
  await app.launch({ documents });
  await app.page.keyboard.press("Control+1");
  await enter(app);
  await expect(glance(app), "a dica sai com o tempo").not.toHaveClass(/shown/, { timeout: 8000 });
  await app.page.keyboard.press("n");
  await expect(glance(app)).toHaveText("Página 2 de 6 · 100%");
  await expect(glance(app)).toHaveClass(/shown/);
  await expect(glance(app)).not.toHaveClass(/shown/);
  await app.page.keyboard.press("Control+-");
  await expect(glance(app)).toHaveText("Página 2 de 6 · 90%");
});

test("o que a tela cheia esconde não conta como escolha da pessoa", async ({ app }) => {
  await app.launch({ documents });
  await goToPage(app, 2);
  await app.page.keyboard.press("F11");
  await expect(shell(app)).toHaveClass(/immersive/);
  await app.page.keyboard.press("Control+Shift+A");
  await app.page.keyboard.press("n");
  await expect
    .poll(async () => (await app.calls("remember_view")).at(-1)?.args.view)
    .toMatchObject({ page: 3, sidebar: true, drawer: true });
  await app.page.keyboard.press("F11");
  await expect(app.workspace, "o que ela abriu durante fica").toHaveClass(/drawer-open/);
  await expect(app.workspace).toHaveClass(/sidebar-open/);
});

test("o painel que o documento pede espera a tela cheia acabar", async ({ app }) => {
  const attached = listing({ attachments: [attachment()], openPanel: true });
  await app.launch({
    documents: [
      ...documents,
      { name: "portfolio.pdf", bytes: textPdf("Portfólio", 2), listing: attached, later: true },
    ],
  });
  await enter(app);
  await app.deliver("portfolio.pdf");
  await app.waitForPage();
  await expect(app.tab("portfolio.pdf")).toHaveClass(/active/);
  await expect(app.page.locator(".attachments-button .badge")).toHaveText("1");
  await expect(app.workspace).not.toHaveClass(/drawer-open/);
  await expect(app.workspace).not.toHaveClass(/sidebar-open/);
  await app.page.keyboard.press("F11");
  await expect(app.workspace).toHaveClass(/drawer-open/);
});

test("a janela que já está em tela cheia, ou sai dela sem o app, é acompanhada", async ({
  app,
}) => {
  await app.launch({ documents, responses: { "plugin:window|is_fullscreen": true } });
  await expect(shell(app), "a página recarregada a encontra assim").toHaveClass(/immersive/);
  await expect(app.workspace).not.toHaveClass(/sidebar-open/);
});

test("sem documento, a tela cheia também tem saída", async ({ app }) => {
  await app.launch();
  await expect(app.page.locator(".welcome")).toBeVisible();
  await app.page.keyboard.press("F11");
  await expect(shell(app)).toHaveClass(/immersive/);
  await app.page.keyboard.press("Escape");
  await expect(shell(app)).not.toHaveClass(/immersive/);
});

test("se o sistema recusa a tela cheia, a janela fica como estava", async ({ app }) => {
  await app.launch({ documents, failures: { "plugin:window|set_fullscreen": "io" } });
  await app.page.keyboard.press("F11");
  await expect(app.page.locator(".toast-error")).toContainText("tela cheia");
  await expect(shell(app)).not.toHaveClass(/immersive/);
  await expect(app.workspace).toHaveClass(/sidebar-open/);
});

test.describe("apresentação", () => {
  const slides = [
    {
      name: "aula.pdf",
      bytes: textPdf("Slide", 5),
    },
  ];

  async function present(app: ViewerApp): Promise<void> {
    await app.page.keyboard.press("Control+l");
    await expect(shell(app)).toHaveClass(/presenting/);
  }

  /** As páginas à vista, e se a primeira cabe inteira na janela. */
  const onScreen = (app: ViewerApp) =>
    app.page.evaluate(() => {
      const pages = [...document.querySelectorAll<HTMLElement>(".workspace.active .page")]
        .filter((page) => page.checkVisibility())
        .map((page) => ({ page: page.dataset.pageNumber, box: page.getBoundingClientRect() }))
        .filter(({ box }) => box.bottom > 0 && box.top < window.innerHeight);
      const [first] = pages;
      const whole =
        first !== undefined &&
        first.box.top >= -1 &&
        first.box.bottom <= window.innerHeight + 1 &&
        first.box.height > window.innerHeight * 0.9;
      return { pages: pages.map(({ page }) => page), whole };
    });

  test("mostra uma página por vez, inteira, no preto, e volta à leitura como ela estava", async ({
    app,
  }) => {
    await app.launch({ documents: slides });
    const { page } = app;
    await chooseZoom(app, "150%");
    await goToPage(app, 2);
    await area(app).evaluate((node) => node.scrollBy(0, 300));
    await settle(app);
    const before = await area(app).evaluate((node) => node.scrollTop);

    await present(app);
    await expect.poll(() => onScreen(app)).toEqual({ pages: ["2"], whole: true });
    await expect(page.locator(".stage")).toHaveCSS("background-color", "rgb(0, 0, 0)");
    await expect(toolbar(app)).toBeHidden();
    await page.mouse.move(600, 1);
    await expect(toolbar(app), "nem o mouse no alto a traz").toBeHidden();
    expect(await asked(app)).toEqual([true]);

    await page.keyboard.press("Escape");
    await expect(shell(app)).not.toHaveClass(/presenting|immersive/);
    await expect(app.workspace).toHaveClass(/sidebar-open/);
    await expect(page.getByRole("textbox", { name: "Zoom" })).toHaveValue("150%");
    await expect.poll(() => area(app).evaluate((node) => node.scrollTop)).toBeCloseTo(before, -1);
    expect(await asked(app)).toEqual([true, false]);
  });

  test("setas, espaço, roda e clique passam a página; a borda do documento é dita", async ({
    app,
  }) => {
    await app.launch({ documents: slides });
    const { page } = app;
    await present(app);
    const at = (label: string) =>
      expect.poll(() => onScreen(app)).toMatchObject({ pages: [label] });
    let here = 1;
    for (const key of ["ArrowRight", "Space", "PageDown", "Enter"]) {
      await page.keyboard.press(key);
      here += 1;
      await at(String(here));
    }
    await page.keyboard.press("ArrowDown");
    await expect(glance(app)).toHaveText("Fim do documento. Esc encerra a apresentação.");
    for (const key of ["ArrowLeft", "PageUp", "Backspace"]) {
      await page.keyboard.press(key);
      here -= 1;
      await at(String(here));
    }
    await page.mouse.click(700, 450);
    await at("3");
    await page.mouse.wheel(0, 100);
    await at("4");
    await page.keyboard.press("Home");
    await at("1");
    await page.keyboard.press("End");
    await at("5");
  });

  test("o clique do menu e o do link não passam a página", async ({ app }) => {
    await app.launch({ documents: slides });
    const { page } = app;
    await present(app);
    await page.mouse.click(700, 450, { button: "right" });
    await expect(page.getByRole("menuitem")).toHaveText([
      /^Próxima página/,
      /^Página anterior/,
      /^Encerrar apresentação/,
    ]);
    await page.mouse.click(300, 300);
    await expect(page.getByRole("menu")).toHaveCount(0);
    expect((await onScreen(app)).pages, "o clique só fechou o menu").toEqual(["1"]);
    await page.mouse.click(700, 450, { button: "right" });
    await page.getByRole("menuitem", { name: "Encerrar apresentação" }).click();
    await expect(shell(app)).not.toHaveClass(/presenting/);
  });

  test("os modos que ela usa não ficam guardados como os da leitura", async ({ app }) => {
    await app.launch({ documents: slides });
    await chooseZoom(app, "125%");
    await present(app);
    await app.page.keyboard.press("ArrowRight");
    await expect
      .poll(async () => (await app.calls("remember_view")).at(-1)?.args.view)
      .toMatchObject({ page: 2, zoom: "1.25", scrollMode: "vertical", sidebar: true });
  });

  test("começada em tela cheia, volta a ela; e nada do teclado do app a atravessa", async ({
    app,
  }) => {
    await app.launch({ documents: slides });
    const { page } = app;
    await enter(app);
    await present(app);
    for (const key of ["Control+w", "Control+f", "Control+e", "F5", "F4", "h", "Control+-"]) {
      await page.keyboard.press(key);
    }
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(app.tab("aula.pdf")).toHaveCount(1);
    await expect.poll(() => onScreen(app)).toEqual({ pages: ["1"], whole: true });
    await page.keyboard.press("Escape");
    await expect(shell(app)).toHaveClass(/immersive/);
    await expect(shell(app)).not.toHaveClass(/presenting/);
    await page.keyboard.press("Escape");
    await expect(shell(app)).not.toHaveClass(/immersive/);
  });

  test("a busca não marca a página que se apresenta, e o F6 alcança um aviso", async ({ app }) => {
    await app.launch({ documents: slides, failures: { export_text: "overwrites_source" } });
    const { page } = app;
    await page.keyboard.press("Control+f");
    await page.keyboard.type("Slide");
    const match = app.workspace.locator(".textLayer .highlight.selected").first();
    await expect(match).toHaveCSS("outline-style", "solid");
    // Um erro, que espera na tela até ser fechado.
    await page.keyboard.press("Control+Shift+X");
    const notice = page.getByRole("alert").locator(".toast:not(.leaving)");
    await expect(notice).toHaveCount(1);

    await present(app);
    await expect(match).toHaveCSS("outline-style", "none");
    await page.keyboard.press("F6");
    const close = notice.getByRole("button", { name: "Fechar aviso" });
    await expect(close).toBeFocused();
    await page.keyboard.press("Space");
    await expect(notice).toHaveCount(0);
    await expect(area(app), "o teclado volta à página").toBeFocused();
    expect((await onScreen(app)).pages, "o espaço fechou o aviso, e só").toEqual(["1"]);
    await page.keyboard.press("Space");
    await expect.poll(() => onScreen(app)).toMatchObject({ pages: ["2"] });
  });

  test("a gaveta aberta por um link se usa pelo teclado, e o Esc a fecha antes de encerrar", async ({
    app,
  }) => {
    const box = { x: 72, y: 600, width: 200, height: 14 };
    const pages = [1, 2, 3].map((number) => ({
      lines: [`Slide ${number}`],
      links: [{ rect: box, action: "/S /GoToE /T << /R /C /N (nota.xml) >>" }],
    }));
    const others = [..."bcdefgh"].map((letter, index) =>
      attachment({ id: index + 2, name: `${letter}.xml` }),
    );
    await app.launch({
      documents: [
        {
          name: "aula.pdf",
          bytes: buildPdf({ pages, attachments: ["nota.xml"] }),
          listing: listing({ attachments: [attachment(), ...others] }),
        },
      ],
    });
    const { page } = app;
    const drawer = page.locator(".drawer");
    await present(app);
    await app.workspace.locator(".annotationLayer a").first().click();
    await expect(drawer).toBeVisible();

    await drawer.getByRole("button", { name: "nota.xml", exact: true }).focus();
    await page.keyboard.press("ArrowDown");
    await expect(drawer.getByRole("button", { name: "b.xml", exact: true })).toBeFocused();
    expect((await onScreen(app)).pages, "a seta é da lista, e não da página").toEqual(["1"]);
    await page.keyboard.press("Space");
    const preview = page.getByRole("dialog", { name: "b.xml" });
    await expect(preview).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(preview).toBeHidden();
    const filter = drawer.getByRole("searchbox");
    await filter.focus();
    await page.keyboard.type("nk");
    await expect(filter).toHaveValue("nk");
    await page.keyboard.press("Escape");
    await expect(filter).toHaveValue("");

    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(shell(app)).toHaveClass(/presenting/);
    await expect(area(app)).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => onScreen(app)).toMatchObject({ pages: ["2"] });
    await page.keyboard.press("Escape");
    await expect(shell(app)).not.toHaveClass(/presenting|immersive/);
  });

  test("o documento que chega no meio encerra a apresentação", async ({ app }) => {
    await app.launch({
      documents: [...slides, { name: "novo.pdf", bytes: textPdf("Novo", 2), later: true }],
    });
    await present(app);
    await app.deliver("novo.pdf");
    await expect(app.tab("novo.pdf")).toHaveClass(/active/);
    await expect(shell(app)).not.toHaveClass(/presenting/);
    await app.waitForPage();
    await app.tab("aula.pdf").click();
    await expect(app.workspace.locator(".pdfViewer")).not.toHaveClass(/singlePageView/);
    await expect(app.workspace).toHaveClass(/sidebar-open/);
  });

  test("o documento que pede tela cheia ao abrir não a consegue", async ({ app }) => {
    const bytes = textPdf("Slide", 3, { pageMode: "FullScreen" });
    await app.launch({ documents: [{ name: "aula.pdf", bytes }] });
    await settle(app);
    expect(await asked(app)).toEqual([]);
    await expect(shell(app)).not.toHaveClass(/immersive|presenting/);
    await expect(pageField(app)).toHaveValue("1");
  });
});
