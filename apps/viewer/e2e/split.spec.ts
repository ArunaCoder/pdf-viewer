// A tela dividida: como se entra e se sai, qual dos dois documentos está em uso, o que as abas
// fazem com ela, a divisória e a janela estreita.

import { expect, test, type ViewerApp } from "./app";
import { textPdf } from "./pdf";
import { beside, boxOf, divide, divider, expectSides, reading, side, sides } from "./split";
import {
  area,
  chooseMore,
  chooseZoom,
  expectFittedWidth,
  goToPage,
  pageField,
  readingPoint,
  settle,
  zoomField,
} from "./view";

const minuta = { name: "minuta.pdf", bytes: textPdf("Minuta", 9) };
const parecer = { name: "parecer.pdf", bytes: textPdf("Parecer", 6) };
const nota = { name: "nota.pdf", bytes: textPdf("Nota", 3) };
/** O `parecer.pdf` fica à frente: é o último. */
const documents = [minuta, parecer];

const spoken = (app: ViewerApp, text: string) =>
  app.page.getByRole("status").filter({ hasText: text });

/** Quanto o documento `name` passa da largura do lado dele, em pixels. */
const overflow = (app: ViewerApp, name: string) =>
  reading(app, name).evaluate((node) => node.scrollWidth - node.clientWidth);

test.describe("entrar e sair", () => {
  test("o atalho põe os dois documentos lado a lado, cada um inteiro no seu espaço", async ({
    app,
  }) => {
    await app.launch({ documents });
    await divide(app);
    await expectSides(app, "parecer.pdf", "minuta.pdf");
    await expect(spoken(app, "Tela dividida: minuta.pdf ao lado de parecer.pdf.")).toHaveCount(1);

    const [left, right] = [await boxOf(sides(app).nth(0)), await boxOf(sides(app).nth(1))];
    expect(left.width, "metade para cada um").toBeCloseTo(right.width, 0);
    expect(left.x + left.width, "um não passa por cima do outro").toBeLessThanOrEqual(right.x);
    expect(right.x + right.width).toBeLessThanOrEqual(1360);
    await expect(sides(app).nth(0)).toHaveAttribute("aria-label", "parecer.pdf, em uso");
    for (const name of ["parecer.pdf", "minuta.pdf"]) {
      await expect.poll(() => overflow(app, name), `${name} cabe na largura`).toBe(0);
      const own = await boxOf(reading(app, name));
      const page = await boxOf(side(app, name).locator(".page").first());
      expect(page.x, "a página começa dentro do lado dela").toBeGreaterThanOrEqual(own.x);
      expect(page.x + page.width).toBeLessThanOrEqual(own.x + own.width);
    }
    await expect(area(app), "o teclado continua no documento").toBeFocused();
  });

  test("com um documento só, o comando diz o que falta", async ({ app }) => {
    await app.launch({ documents: [parecer] });
    await app.page.keyboard.press("Control+Shift+d");
    await expect(app.page.locator(".toast")).toContainText(
      "Abra outro documento para dividir a tela.",
    );
    await expect(app.page.locator(".stage")).not.toHaveClass(/divided/);
    await app.page.keyboard.press("Control+Shift+l");
    await expect(app.page.locator(".toast").last()).toContainText(
      "Divida a tela para rolar dois documentos juntos.",
    );
  });

  test("com mais de dois, a pessoa escolhe o do lado pelo teclado, o mais recente primeiro", async ({
    app,
  }) => {
    await app.launch({ documents: [minuta, nota, parecer] });
    await app.tab("minuta.pdf").click();
    await app.waitForPage();
    await app.page.keyboard.press("Control+Shift+d");
    const menu = app.page.getByRole("menu");
    await expect(menu).toContainText("Abrir ao lado");
    await expect(menu.getByRole("menuitem")).toHaveText(["parecer.pdf", "nota.pdf"]);
    await app.page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(app.page.locator(".stage")).not.toHaveClass(/divided/);
    await expect(area(app)).toBeFocused();

    await app.page.keyboard.press("Control+Shift+d");
    await app.page.keyboard.press("End");
    await app.page.keyboard.press("Enter");
    await expectSides(app, "minuta.pdf", "nota.pdf");
    await expect(area(app)).toBeFocused();
  });

  test("o arquivo de mesmo nome que outro aberto aparece com a pasta", async ({ app }) => {
    await app.launch({
      documents: [
        { ...minuta, folder: "C:\\Contratos\\v1" },
        { ...minuta, folder: "C:\\Contratos\\v2" },
        parecer,
      ],
    });
    await app.page.keyboard.press("Control+Shift+d");
    await app.page.getByRole("menuitem", { name: "minuta.pdf (v2)" }).click();
    await expect(app.page.locator(".split-name")).toHaveText(["parecer.pdf", "minuta.pdf (v2)"]);
    await app.tab("minuta.pdf").first().click();
    await expect(app.page.locator(".split-name")).toHaveText([
      "minuta.pdf (v1)",
      "minuta.pdf (v2)",
    ]);
  });

  test("o menu da aba abre ao lado, e o “Mais opções” desfaz", async ({ app }) => {
    await app.launch({ documents: [minuta, nota, parecer] });
    await app.tab("nota.pdf").click({ button: "right" });
    await app.page.getByRole("menuitem", { name: "Abrir ao lado" }).click();
    await expectSides(app, "parecer.pdf", "nota.pdf");

    // Quem já está na tela não se abre ao lado: o menu dela fala da divisão que há.
    await app.tab("nota.pdf").click({ button: "right" });
    await expect(app.page.getByRole("menuitem", { name: "Abrir ao lado" })).toHaveCount(0);
    await expect(app.page.getByRole("menuitemcheckbox", { name: "Dividir a tela" })).toBeChecked();
    await app.page.keyboard.press("Escape");

    await chooseMore(app, "Dividir a tela");
    await expect(app.page.locator(".stage")).not.toHaveClass(/divided/);
    await expect(app.page.locator(".split-head, .split-divider")).toHaveCount(0);
    await expect(app.tab("parecer.pdf")).toHaveClass(/active/);
    await expect(spoken(app, "Divisão desfeita.")).toHaveCount(1);
  });

  test("desfeita a divisão, quem fica volta à mesma página, ao mesmo zoom e aos painéis", async ({
    app,
  }) => {
    await app.launch({ documents });
    await chooseZoom(app, "150%");
    await goToPage(app, 4);
    await app.page.mouse.move(700, 500);
    await app.page.mouse.wheel(0, 300);
    await settle(app);
    const before = await readingPoint(app);
    await expect(app.workspace).toHaveClass(/sidebar-open/);

    await divide(app);
    await expect(app.workspace, "o espaço é dos documentos").not.toHaveClass(/sidebar-open/);
    await settle(app);
    expect((await readingPoint(app)).page).toBe(before.page);
    await expect(zoomField(app)).toHaveValue("150%");

    await app.page.getByRole("button", { name: "Desfazer a divisão" }).click();
    await expect(app.workspace).toHaveClass(/sidebar-open/);
    await settle(app);
    const after = await readingPoint(app);
    expect(after.page).toBe(before.page);
    expect(after.down).toBeCloseTo(before.down, 2);
    await expect(zoomField(app)).toHaveValue("150%");
    expect((await boxOf(app.workspace)).width).toBe(1360);
    await expect(area(app)).toBeFocused();
  });

  test("fechar um dos dois devolve a tela inteira ao outro, no ponto em que estava", async ({
    app,
  }) => {
    await app.launch({ documents });
    await chooseZoom(app, "Ajustar à largura");
    await goToPage(app, 3);
    await divide(app);
    await beside(app).locator(".split-name").click();
    await expectSides(app, "minuta.pdf", "parecer.pdf");
    await app.page.keyboard.press("Control+w");
    await expect(app.page.locator(".tab")).toHaveCount(1);
    await expect(app.page.locator(".stage")).not.toHaveClass(/divided/);
    await expect(app.tab("parecer.pdf")).toHaveClass(/active/);
    await expect(pageField(app)).toHaveValue("3");
    await expectFittedWidth(app, 3);
    await expect(area(app), "o teclado passa ao que ficou").toBeFocused();
  });

  test("fechar a aba do que não está em uso não mexe no que está", async ({ app }) => {
    await app.launch({ documents: [nota, minuta, parecer] });
    await goToPage(app, 2);
    await app.tab("minuta.pdf").click({ button: "right" });
    await app.page.getByRole("menuitem", { name: "Abrir ao lado" }).click();
    await expectSides(app, "parecer.pdf", "minuta.pdf");
    await app.tab("minuta.pdf").click({ button: "middle" });
    await expect(app.page.locator(".tab")).toHaveCount(2);
    await expect(app.page.locator(".stage")).not.toHaveClass(/divided/);
    await expect(app.tab("parecer.pdf")).toHaveClass(/active/);
    await expect(pageField(app)).toHaveValue("2");
    expect((await boxOf(app.workspace)).width).toBe(1360);
  });
});

test.describe("quem está em uso", () => {
  test("o clique passa o uso, sem rolar e com o foco onde se clicou", async ({ app }) => {
    await app.launch({ documents });
    await divide(app);
    await app.page.mouse.move(1000, 500);
    await app.page.mouse.wheel(0, 700);
    await expect(side(app, "minuta.pdf").getByText("Minuta, página 2")).toBeInViewport();
    await settle(app, reading(app, "minuta.pdf"));
    await expectSides(app, "parecer.pdf", "minuta.pdf");
    const points = async () => [
      await readingPoint(app, reading(app, "minuta.pdf")),
      await readingPoint(app, reading(app, "parecer.pdf")),
    ];
    const before = await points();

    await side(app, "minuta.pdf").getByText("Minuta, página 2").click();
    await expectSides(app, "minuta.pdf", "parecer.pdf");
    await expect(app.page.locator(".toolbar")).toContainText("de 9");
    await expect(spoken(app, "minuta.pdf em uso.")).toHaveCount(1);
    await expect(app.workspace.locator(".textLayer:focus"), "o texto em que se clicou").toHaveCount(
      1,
    );
    await settle(app);
    expect(await points()).toEqual(before);
    // A marca não é só de cor: está escrito no lado em uso.
    await expect(app.workspace.locator(".split-use")).toHaveText("Em uso");
    await expect(app.workspace.locator(".split-use")).toBeVisible();
    await expect(beside(app).locator(".split-use")).toBeHidden();
  });

  test("o arrasto que passa o uso já seleciona o texto, só no documento dele", async ({ app }) => {
    await app.launch({ documents });
    await divide(app);
    const line = await boxOf(side(app, "minuta.pdf").getByText("Minuta, página 1"));
    await app.page.mouse.move(line.x + line.width - 1, line.y + line.height / 2);
    await app.page.mouse.down();
    const other = await boxOf(side(app, "parecer.pdf").getByText("Parecer, página 1"));
    await app.page.mouse.move(other.x + 10, line.y + 60, { steps: 12 });
    await app.page.mouse.up();
    await expectSides(app, "minuta.pdf", "parecer.pdf");
    const selected = await app.page.evaluate(() => String(document.getSelection()));
    expect(selected, "o gesto selecionou").toContain("página 1");
    expect("Minuta, página 1", "e nada além da linha dele").toContain(selected);
  });

  test("o F6 alcança os dois lados, e o uso vai junto do foco", async ({ app }) => {
    await app.launch({ documents });
    await divide(app);
    const { page } = app;
    const place = () =>
      page.evaluate(() => {
        const { activeElement: focused } = document;
        const found = [".tabs", ".toolbar", ".split-pair", ".viewer-container"].find((selector) =>
          focused?.closest(selector),
        );
        return `${found} ${focused?.closest(".workspace")?.getAttribute("aria-label") ?? ""}`.trim();
      });
    await expect(reading(app, "parecer.pdf")).toBeFocused();
    const seen: string[] = [];
    for (let step = 0; step < 5; step += 1) {
      await page.keyboard.press("F6");
      seen.push(await place());
    }
    expect(seen).toEqual([
      ".split-pair minuta.pdf, ao lado",
      ".viewer-container minuta.pdf, em uso",
      ".tabs",
      ".toolbar",
      ".viewer-container parecer.pdf, em uso",
    ]);
    for (let step = 0; step < 3; step += 1) await page.keyboard.press("Shift+F6");
    expect(await place()).toBe(".viewer-container minuta.pdf, em uso");
  });

  test("barra, atalhos, busca e impressão são do documento em uso", async ({ app }) => {
    await app.launch({ documents });
    await divide(app);
    const { page } = app;
    await beside(app).locator(".split-name").click();
    await expectSides(app, "minuta.pdf", "parecer.pdf");
    await chooseZoom(app, "50%");
    await goToPage(app, 5);
    await expect(pageField(app)).toHaveValue("5");
    await page.keyboard.press("Control+f");
    await page.keyboard.type("página 7");
    await expect(app.workspace.locator(".highlight.selected")).toBeVisible();
    await expect(beside(app).locator(".highlight")).toHaveCount(0);
    await page.keyboard.press("Escape");

    await app.tab("parecer.pdf").click();
    await expectSides(app, "parecer.pdf", "minuta.pdf");
    await expect(pageField(app)).toHaveValue("1");
    await expect(zoomField(app)).not.toHaveValue("50%");
    await page.keyboard.press("Control+p");
    await expect(page.getByRole("dialog")).toContainText("parecer.pdf");
  });

  test("a mão vale no lado em uso, e arrasta só ele", async ({ app }) => {
    await app.launch({ documents });
    await divide(app);
    await app.page.keyboard.press("h");
    const before = await readingPoint(app, reading(app, "minuta.pdf"));
    const { x, y } = await boxOf(reading(app, "parecer.pdf"));
    await app.page.mouse.move(x + 300, y + 500);
    await app.page.mouse.down();
    await app.page.mouse.move(x + 300, y + 200, { steps: 5 });
    await app.page.mouse.up();
    expect((await readingPoint(app)).down).toBeGreaterThan(0.1);
    expect(await readingPoint(app, reading(app, "minuta.pdf"))).toEqual(before);
  });
});

test.describe("abas", () => {
  test("a de fora troca o documento em uso, e a do outro lado só passa o uso", async ({ app }) => {
    await app.launch({ documents: [nota, ...documents] });
    await app.tab("minuta.pdf").click({ button: "right" });
    await app.page.getByRole("menuitem", { name: "Abrir ao lado" }).click();
    await expectSides(app, "parecer.pdf", "minuta.pdf");

    await app.tab("minuta.pdf").click();
    await expectSides(app, "minuta.pdf", "parecer.pdf");
    await expect(sides(app).nth(0)).toHaveAttribute("aria-label", "parecer.pdf, ao lado");

    await app.tab("nota.pdf").click();
    await expectSides(app, "nota.pdf", "parecer.pdf");
    await expect(sides(app).nth(1), "no lugar da que estava em uso").toHaveAttribute(
      "aria-label",
      "nota.pdf, em uso",
    );
    await app.waitForPage();
    await expect(area(app)).toBeFocused();
    await expect.poll(() => overflow(app, "nota.pdf")).toBe(0);
  });

  test("a faixa mostra quais são as duas que estão na tela", async ({ app }) => {
    await app.launch({ documents: [nota, ...documents] });
    await app.tab("minuta.pdf").click({ button: "right" });
    await app.page.getByRole("menuitem", { name: "Abrir ao lado" }).click();
    await expect(app.tab("parecer.pdf").locator(".tab-split")).toBeVisible();
    await expect(app.tab("minuta.pdf").locator(".tab-split")).toBeVisible();
    await expect(app.tab("nota.pdf").locator(".tab-split")).toBeHidden();
    await expect(app.page.getByRole("tab", { name: "minuta.pdf, ao lado" })).toHaveCount(1);
    const mark = await boxOf(app.tab("minuta.pdf").locator(".tab-split"));
    const close = await boxOf(app.tab("minuta.pdf").locator(".tab-close"));
    expect(close.x, "o botão de fechar não cobre a marca").toBeGreaterThanOrEqual(
      mark.x + mark.width,
    );
    await app.page.getByRole("button", { name: "Desfazer a divisão" }).click();
    await expect(app.page.locator(".tab-split:visible")).toHaveCount(0);
  });

  test("o documento que chega toma o lugar do que está em uso", async ({ app }) => {
    await app.launch({ documents: [...documents, { ...nota, later: true }] });
    await divide(app);
    await app.deliver("nota.pdf");
    await expectSides(app, "nota.pdf", "minuta.pdf");
    await expect(app.page.locator(".tab")).toHaveCount(3);
  });
});

test.describe("a divisória", () => {
  test("arrasta-se com o mouse até o mínimo de cada lado, e dois cliques igualam", async ({
    app,
  }) => {
    await app.launch({ documents });
    await divide(app);
    const { mouse } = app.page;
    const pull = async (distance: number): Promise<void> => {
      const { x, width } = await boxOf(divider(app));
      await mouse.move(x + width / 2, 600);
      await mouse.down();
      await mouse.move(x + width / 2 + distance / 2, 600);
      await mouse.move(x + width / 2 + distance, 600);
      await mouse.up();
    };
    const widths = async () => [
      (await boxOf(sides(app).nth(0))).width,
      (await boxOf(sides(app).nth(1))).width,
    ];

    await pull(120);
    expect(await widths()).toEqual([796, 556]);
    await expect(area(app), "quem arrasta não sai da leitura").toBeFocused();
    await expect.poll(() => overflow(app, "minuta.pdf"), "a página acompanha").toBe(0);
    await pull(900);
    expect(await widths()).toEqual([952, 400]);
    await pull(-1200);
    expect(await widths()).toEqual([400, 952]);
    await divider(app).dblclick();
    expect(await widths()).toEqual([676, 676]);
  });

  test("anda com as setas, Home, End e Enter, e diz onde está", async ({ app }) => {
    await app.launch({ documents });
    await divide(app);
    const { page } = app;
    const first = async () => (await boxOf(sides(app).nth(0))).width;
    // Do cabeçalho do segundo documento, um passo de Tab para trás.
    await page.keyboard.press("F6");
    await page.keyboard.press("Shift+Tab");
    await expect(divider(app)).toBeFocused();
    await expect(divider(app)).toHaveAttribute("aria-orientation", "vertical");
    await expect(divider(app)).toHaveAttribute("aria-valuenow", "50");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    expect(await first()).toBe(708);
    await expect(divider(app)).toHaveAttribute("aria-valuenow", "52");
    await page.keyboard.press("ArrowLeft");
    expect(await first()).toBe(692);
    await page.keyboard.press("End");
    expect(await first()).toBe(952);
    await expect(divider(app)).toHaveAttribute("aria-valuenow", "70");
    await expect(divider(app)).toHaveAttribute("aria-valuemax", "70");
    await page.keyboard.press("Home");
    expect(await first()).toBe(400);
    await page.keyboard.press("Enter");
    expect(await first()).toBe(676);
    await expect(divider(app)).toBeFocused();
    await expect(pageField(app), "o documento não rolou com as setas").toHaveValue("1");
  });

  test("a janela que encolhe não deixa nenhum lado abaixo do mínimo", async ({ app }) => {
    await app.launch({ documents });
    await divide(app);
    await divider(app).focus();
    await app.page.keyboard.press("End");
    await app.page.setViewportSize({ width: 1000, height: 700 });
    for (const index of [0, 1]) {
      const { width, x } = await boxOf(sides(app).nth(index));
      expect(width).toBeGreaterThanOrEqual(400);
      expect(x + width).toBeLessThanOrEqual(1000);
    }
    await expect.poll(() => overflow(app, "parecer.pdf")).toBe(0);
    await expect.poll(() => overflow(app, "minuta.pdf")).toBe(0);
  });
});

test.describe("na janela estreita", () => {
  test.use({ viewport: { width: 720, height: 480 } });

  test("um documento fica em cima do outro, legível e sem nada cortado", async ({ app }) => {
    await app.launch({ documents });
    await divide(app);
    const top = await boxOf(sides(app).nth(0));
    const bottom = await boxOf(sides(app).nth(1));
    expect([top.width, bottom.width]).toEqual([720, 720]);
    expect(top.y + top.height).toBeLessThanOrEqual(bottom.y);
    expect(bottom.y + bottom.height).toBeLessThanOrEqual(480);
    for (const name of ["parecer.pdf", "minuta.pdf"]) {
      await expect.poll(() => overflow(app, name)).toBe(0);
      await expect(side(app, name).locator(".split-head")).toBeInViewport({ ratio: 1 });
      const page = await boxOf(side(app, name).locator(".page").first());
      expect(page.width, "a página tem a largura da janela").toBeGreaterThan(640);
    }
    const width = await app.page.evaluate(() => document.documentElement.scrollWidth);
    expect(width, "a janela não rola para os lados").toBe(720);

    await expect(divider(app)).toHaveAttribute("aria-orientation", "horizontal");
    await divider(app).focus();
    await app.page.keyboard.press("ArrowDown");
    expect((await boxOf(sides(app).nth(0))).height).toBe(top.height + 16);
    await app.page.keyboard.press("End");
    expect((await boxOf(sides(app).nth(1))).height).toBe(150);
  });

  test("o painel cobre a página, em vez de a espremer", async ({ app }) => {
    await app.launch({ documents });
    await divide(app);
    const width = async () => (await boxOf(app.workspace.locator(".page").first())).width;
    const before = await width();
    await app.page.keyboard.press("Control+Shift+a");
    const drawer = app.workspace.locator(".drawer");
    await expect(drawer).toBeInViewport({ ratio: 1 });
    await app.page.waitForTimeout(400);
    expect(await width()).toBe(before);
    const covered = await boxOf(drawer);
    const own = await boxOf(app.workspace);
    expect(covered.y, "sem passar pelo outro documento").toBeGreaterThanOrEqual(own.y);
    expect(covered.y + covered.height).toBeLessThanOrEqual(own.y + own.height);
    await app.page.keyboard.press("Control+Shift+a");
    await expect(drawer).toBeHidden();
  });

  test("a janela que se alarga põe os dois lado a lado, no mesmo ponto", async ({ app }) => {
    await app.launch({ documents });
    await divide(app);
    await goToPage(app, 3);
    await app.page.setViewportSize({ width: 1360, height: 900 });
    const [left, right] = [await boxOf(sides(app).nth(0)), await boxOf(sides(app).nth(1))];
    expect(left.y).toBe(right.y);
    await settle(app);
    expect((await readingPoint(app)).page).toBe(3);
    await expect.poll(() => overflow(app, "parecer.pdf")).toBe(0);
  });
});
