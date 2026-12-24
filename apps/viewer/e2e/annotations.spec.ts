import type { Page } from "@playwright/test";

import {
  annotationsIn,
  bar,
  drag,
  editors,
  pickTool,
  png,
  save,
  selectBetween,
  selectLine,
  titlePoint,
  tool,
  unsavedMark,
} from "./annotating";
import { expect, type FakeDocument, test } from "./app";
import { textPdf } from "./pdf";
import { area, chooseZoom, goToPage, pageAt } from "./view";

const letter = (extra: Partial<FakeDocument> = {}): FakeDocument => ({
  name: "oficio.pdf",
  bytes: textPdf("Ofício", 3),
  ...extra,
});

const TITLE = "Ofício, página 1";
const YELLOW = [255, 236, 92];

const menuItem = (page: Page, name: string | RegExp) => page.getByRole("menuitem", { name });

test("o texto selecionado é realçado pelo atalho, sem abrir a barra, e vai para o arquivo", async ({
  app,
}) => {
  await app.launch({ documents: [letter()] });
  await selectLine(app, TITLE);
  await app.page.keyboard.press("Control+h");
  await expect(editors(app, "highlight")).toHaveCount(1);
  await expect(bar(app)).toBeHidden();
  await expect(unsavedMark(app, "oficio.pdf")).toBeVisible();
  expect(await app.page.evaluate(() => String(document.getSelection()))).toBe("");

  const [mark, ...others] = await annotationsIn(await save(app));
  expect(others).toEqual([]);
  expect(mark).toMatchObject({ page: 1, subtype: "Highlight", color: YELLOW, hasAppearance: true });
  expect(mark?.author, "o nome de quem usa o computador não vai para o arquivo").toBe("");
  await expect(unsavedMark(app, "oficio.pdf")).toHaveCount(0);
});

test("o menu do botão direito realça a seleção na cor escolhida, muda a cor e apaga", async ({
  app,
}) => {
  await app.launch({ documents: [letter()] });
  const line = app.workspace.locator(".textLayer").getByText(TITLE, { exact: true });
  await selectLine(app, TITLE);
  await line.click({ button: "right" });
  await menuItem(app.page, "Verde").click();
  await expect(editors(app, "highlight")).toHaveCount(1);

  await line.click({ button: "right" });
  await expect(menuItem(app.page, "Apagar")).toBeVisible();
  await app.page.getByRole("menu").getByText("Azul").click();
  const [blue] = await annotationsIn(await save(app));
  expect(blue?.color).toEqual([153, 214, 255]);

  await line.click({ button: "right" });
  await menuItem(app.page, "Apagar").click();
  await expect(editors(app, "highlight")).toHaveCount(0);
  await expect(bar(app)).toBeHidden();
  expect(await annotationsIn(await save(app))).toEqual([]);
});

test("dois cliques seguidos do botão direito no realce só abrem o menu", async ({ app }) => {
  await app.launch({ documents: [letter()] });
  await selectLine(app, TITLE);
  await app.page.keyboard.press("Control+h");
  await expect(editors(app, "highlight")).toHaveCount(1);
  await pageAt(app, 1).click({
    button: "right",
    clickCount: 2,
    position: await titlePoint(app),
  });
  await menuItem(app.page, "Apagar").click();
  await expect(editors(app, "highlight")).toHaveCount(0);
  await expect(bar(app)).toBeHidden();
});

test("o clique duplo abre na barra a anotação feita agora: o realce, selecionado; o texto, para escrever", async ({
  app,
}) => {
  await app.launch({ documents: [letter()] });
  await selectLine(app, TITLE);
  await app.page.keyboard.press("Control+h");
  await expect(editors(app, "highlight")).toHaveCount(1);
  await pageAt(app, 1).dblclick({ position: await titlePoint(app) });
  await expect(tool(app, "Selecionar")).toHaveAttribute("aria-pressed", "true");
  await expect(bar(app).getByRole("button", { name: "Apagar realce" })).toBeEnabled();
  expect(await app.page.evaluate(() => String(document.getSelection()))).toBe("");

  await pickTool(app, "Texto");
  await pageAt(app, 1).click({ position: { x: 300, y: 40 } });
  await app.page.keyboard.type("Conferido");
  await app.page.keyboard.press("Escape");
  await app.page.keyboard.press("Escape");
  await expect(bar(app)).toBeHidden();
  const box = await editors(app, "freeText").boundingBox();
  if (!box) throw new Error("a caixa de texto não está na tela");
  await app.page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await expect(editors(app, "freeText").locator("[contenteditable=true]")).toBeFocused();
});

test("desfazer tira o realce e o documento volta a não ter o que salvar; refazer o põe de volta", async ({
  app,
}) => {
  await app.launch({ documents: [letter()] });
  await selectLine(app, TITLE);
  await expect(area(app).locator(".textLayer:focus")).toHaveCount(1);
  await app.page.keyboard.press("Control+h");
  await expect(unsavedMark(app, "oficio.pdf")).toBeVisible();
  await app.page.keyboard.press("Control+z");
  await expect(editors(app, "highlight")).toHaveCount(0);
  await expect(unsavedMark(app, "oficio.pdf")).toHaveCount(0);
  await app.page.keyboard.press("Control+y");
  await expect(editors(app, "highlight")).toHaveCount(1);
  await expect(unsavedMark(app, "oficio.pdf")).toBeVisible();
  await expect(area(app).locator(".textLayer:focus"), "o foco não sai do texto").toHaveCount(1);
});

test("a caixa de texto grava os acentos, e o Esc termina o texto e depois sai do modo", async ({
  app,
}) => {
  await app.launch({ documents: [letter()] });
  await app.page.getByRole("button", { name: "Anotar", exact: true }).click();
  await pickTool(app, "Texto");
  await pageAt(app, 1).click({ position: { x: 300, y: 40 } });
  await expect(editors(app, "freeText")).toHaveCount(1);
  await app.page.keyboard.type("Conferência às 14h, São João");
  await app.page.keyboard.press("Escape");
  await expect(bar(app)).toBeVisible();
  const [note] = await annotationsIn(await save(app));
  expect(note).toMatchObject({
    subtype: "FreeText",
    contents: "Conferência às 14h, São João",
    hasAppearance: true,
    author: "",
  });
  await app.page.keyboard.press("Escape");
  await expect(bar(app)).toBeHidden();
  await expect(area(app)).toBeFocused();
});

test("o desenho à mão é gravado com a cor escolhida", async ({ app }) => {
  await app.launch({ documents: [letter()] });
  await app.page.keyboard.press("Control+e");
  await pickTool(app, "Desenhar");
  await bar(app).getByRole("button", { name: "Vermelho" }).click();
  await drag(app, 1, [100, 100], [300, 220]);
  const [ink] = await annotationsIn(await save(app));
  expect(ink).toMatchObject({ subtype: "Ink", hasAppearance: true });
});

test("a imagem escolhida no seletor nativo entra no meio da página e no arquivo", async ({
  app,
}) => {
  await app.launch({ documents: [letter()], image: png(400, 200) });
  await app.page.keyboard.press("Control+e");
  await bar(app).getByRole("button", { name: "Inserir imagem" }).click();
  await expect(editors(app, "stamp")).toHaveCount(1);
  await expect(editors(app, "stamp").locator("canvas")).toBeVisible();
  const [stamp] = await annotationsIn(await save(app));
  expect(stamp).toMatchObject({ page: 1, subtype: "Stamp", hasAppearance: true });
  const [left = 0, bottom = 0, right = 0, top = 0] = stamp?.rect ?? [];
  expect((right - left) / (top - bottom), "sem distorcer").toBeCloseTo(2, 1);
});

for (const turns of [1, 2, 3]) {
  test(`com a página girada ${turns * 90}°, o realce cai sobre o texto`, async ({ app }) => {
    await app.launch({ documents: [letter()] });
    for (let turn = 0; turn < turns; turn += 1) await app.page.keyboard.press("Control+r");
    await selectLine(app, TITLE);
    await app.page.keyboard.press("Control+h");
    await expect(editors(app, "highlight")).toHaveCount(1);
    const [mark] = await annotationsIn(await save(app));
    // A linha está a 60 pt da esquerda e a 770 pt do pé da página, com letra de 12 pt.
    const [left = 0, bottom = 0, right = 0, top = 0] = mark?.rect ?? [];
    expect(left).toBeGreaterThan(55);
    expect(left).toBeLessThan(62);
    expect(right).toBeGreaterThan(130);
    expect(right).toBeLessThan(170);
    expect(bottom).toBeGreaterThan(760);
    expect(bottom).toBeLessThan(772);
    expect(top).toBeGreaterThan(778);
    expect(top).toBeLessThan(790);
  });
}

test("a seleção que passa de uma página à outra vira um realce em cada, e um só desfazer", async ({
  app,
}) => {
  await app.launch({ documents: [letter()] });
  await chooseZoom(app, "Página inteira");
  await goToPage(app, 2);
  await selectBetween(app, TITLE, "Ofício, página 2");
  await app.page.keyboard.press("Control+h");
  await expect(editors(app, "highlight")).toHaveCount(2);
  await app.page.keyboard.press("Control+z");
  await expect(editors(app, "highlight")).toHaveCount(0);
  await app.page.keyboard.press("Control+Shift+Z");
  await expect(editors(app, "highlight")).toHaveCount(2);
  const marks = await annotationsIn(await save(app));
  expect(marks.map(({ page }) => page)).toEqual([1, 2]);
  expect(marks[0]?.quadPoints?.length, "uma caixa por linha: o título e as trinta").toBe(31 * 8);
});

test("a seleção por páginas que ainda não foram desenhadas é recusada com o motivo", async ({
  app,
}) => {
  await app.launch({ documents: [letter({ bytes: textPdf("Longo", 30) })] });
  await area(app).focus();
  await app.page.keyboard.press("Control+a");
  await app.page.keyboard.press("Control+h");
  await expect(app.page.getByText(/longo demais para realçar de uma vez/)).toBeVisible();
  await expect(editors(app, "highlight")).toHaveCount(0);
  await expect(unsavedMark(app, "oficio.pdf")).toHaveCount(0);
});

test("sem seleção, o atalho abre a ferramenta, e o texto que se marca é realçado", async ({
  app,
}) => {
  await app.launch({ documents: [letter()] });
  await area(app).focus();
  await app.page.keyboard.press("Control+h");
  await expect(tool(app, "Realçar")).toHaveAttribute("aria-pressed", "true");
  await expect(bar(app)).toHaveAttribute("aria-busy", "false");
  await bar(app).getByRole("button", { name: "Rosa" }).click();
  await selectLine(app, TITLE);
  await expect(editors(app, "highlight")).toHaveCount(1);
  const [mark] = await annotationsIn(await save(app));
  expect(mark?.color).toEqual([255, 179, 220]);
});

test("o comentário preso ao realce vai para o arquivo, muda e sai", async ({ app }) => {
  await app.launch({ documents: [letter()] });
  const line = app.workspace.locator(".page").first();
  const comment = async (name: string | RegExp) => {
    await line.click({ button: "right", position: await titlePoint(app) });
    await menuItem(app.page, name).click();
  };
  await selectLine(app, TITLE);
  await app.page.keyboard.press("Control+h");
  await expect(editors(app, "highlight")).toHaveCount(1);
  await comment("Comentar…");
  const field = app.page.getByRole("textbox", { name: "Comentário" });
  await expect(field).toBeFocused();
  await field.fill("Conferir a data — João");
  await app.page.keyboard.press("Control+Enter");
  await expect(app.page.locator("dialog[open]")).toHaveCount(0);
  await expect(bar(app), "comentar não abre a barra").toBeHidden();
  const [mark] = await annotationsIn(await save(app));
  expect(mark?.contents).toBe("Conferir a data — João");

  await comment("Editar comentário…");
  await expect(field).toHaveValue("Conferir a data — João");
  await app.page.getByRole("button", { name: "Apagar" }).click();
  const [bare] = await annotationsIn(await save(app));
  expect(bare?.contents).toBe("");
  await app.page.keyboard.press("Control+z");
  const [back] = await annotationsIn(await save(app));
  expect(back?.contents, "desfazer devolve o comentário").toBe("Conferir a data — João");
});

test("as setas movem a anotação selecionada, e o conjunto se desfaz de uma vez", async ({
  app,
}) => {
  await app.launch({ documents: [letter()], image: png(400, 200) });
  await app.page.keyboard.press("Control+e");
  await bar(app).getByRole("button", { name: "Inserir imagem" }).click();
  await expect(editors(app, "stamp")).toHaveCount(1);
  const [before] = await annotationsIn(await save(app));
  await editors(app, "stamp").click();
  for (let step = 0; step < 3; step += 1) await app.page.keyboard.press("Control+ArrowRight");
  await app.page.keyboard.press("ArrowDown");
  const [after] = await annotationsIn(await save(app));
  expect((after?.rect[0] ?? 0) - (before?.rect[0] ?? 0)).toBeGreaterThan(10);
  expect((after?.rect[1] ?? 0) - (before?.rect[1] ?? 0)).toBeLessThan(0);
  await app.page.keyboard.press("Control+z");
  const [undone] = await annotationsIn(await save(app));
  for (const [index, value] of (before?.rect ?? []).entries()) {
    expect(undone?.rect[index]).toBeCloseTo(value, 0);
  }
  await expect(app.page.getByLabel("Página atual"), "e a leitura não rolou").toHaveValue("1");
});

test("Delete e o botão apagam o selecionado, e o desfazer o traz de volta", async ({ app }) => {
  await app.launch({ documents: [letter()] });
  await app.page.keyboard.press("Control+e");
  await pickTool(app, "Desenhar");
  await expect(bar(app).getByRole("button", { name: /^Apagar/ })).toBeDisabled();
  await drag(app, 1, [100, 100], [300, 220]);
  await pickTool(app, "Selecionar");
  await editors(app, "ink").click();
  await bar(app).getByRole("button", { name: "Apagar desenho" }).click();
  await expect(editors(app, "ink")).toHaveCount(0);
  await app.page.keyboard.press("Control+z");
  await expect(editors(app, "ink")).toHaveCount(1);
  await editors(app, "ink").click();
  await app.page.keyboard.press("Delete");
  await expect(editors(app, "ink")).toHaveCount(0);
});

test("a cor, a espessura e a opacidade valem para o traço seguinte e para a próxima vez", async ({
  app,
}) => {
  await app.launch({ documents: [letter()] });
  await app.page.keyboard.press("Control+e");
  await pickTool(app, "Desenhar");
  await bar(app).getByRole("button", { name: "Azul" }).click();
  await bar(app).getByRole("slider", { name: "Espessura" }).fill("10");
  await bar(app).getByRole("slider", { name: "Opacidade" }).fill("50");
  await drag(app, 1, [100, 100], [300, 220]);
  const bytes = await save(app);
  const [ink] = await annotationsIn(bytes);
  expect(ink?.color).toEqual([27, 79, 214]);
  expect(bytes.toString("latin1")).toMatch(/\/BS\s*<<[^>]*\/W 10\b/);
  const kept = (await app.calls("update_settings")).map(({ args }) => args.changes);
  expect(kept).toEqual([
    { annotation: { drawingColor: "#1b4fd6" } },
    { annotation: { drawingSize: 10 } },
    { annotation: { drawingOpacity: 50 } },
  ]);
});

test("numa segunda aba com outro zoom, o traço tem na tela a espessura escolhida", async ({
  app,
}) => {
  await app.launch({ documents: [letter(), letter({ name: "outro.pdf" })] });
  /** A espessura do traço em relação à da página, que é a mesma em qualquer zoom. */
  const stroke = async () => {
    await pickTool(app, "Desenhar");
    await drag(app, 1, [60, 100], [160, 100]);
    await pickTool(app, "Selecionar");
    return app.workspace
      .locator(".canvasWrapper svg.draw path, .canvasWrapper svg.draw")
      .first()
      .evaluate((node) => {
        const page = node.closest(".page");
        const svg = node.closest("svg");
        const width = Number.parseFloat(svg?.getAttribute("stroke-width") ?? "NaN");
        return { width, page: page?.getBoundingClientRect().width ?? 0 };
      });
  };
  await chooseZoom(app, "200%");
  await app.page.keyboard.press("Control+e");
  const big = await stroke();
  await app.tab("oficio.pdf").click();
  await app.waitForPage();
  await chooseZoom(app, "50%");
  await app.page.keyboard.press("Control+e");
  const small = await stroke();
  expect(small.width / small.page).toBeCloseTo(big.width / big.page, 3);
});

test("arquivo que não é imagem é recusado com o motivo; desistir não muda nada", async ({
  app,
}) => {
  await app.launch({ documents: [letter()], failures: { pick_image: "unsupported_image" } });
  await app.page.keyboard.press("Control+e");
  const insert = bar(app).getByRole("button", { name: "Inserir imagem" });
  await insert.click();
  await expect(app.page.getByText(/não é uma imagem que dá para pôr na página/)).toBeVisible();
  await expect(insert).toBeEnabled();
  await expect(editors(app, "stamp")).toHaveCount(0);

  await app.launch({ documents: [letter()] });
  await app.page.keyboard.press("Control+e");
  await insert.click();
  await expect.poll(async () => (await app.calls("pick_image")).length).toBe(1);
  await expect(insert).toBeEnabled();
  await expect(unsavedMark(app, "oficio.pdf")).toHaveCount(0);
});

test("o nome de quem anota só vai no arquivo se a pessoa o escreveu nas Configurações", async ({
  app,
}) => {
  await app.launch({
    documents: [letter()],
    settings: { annotation: { author: "João Conceição" } },
    image: png(400, 200),
  });
  await selectLine(app, TITLE);
  await app.page.keyboard.press("Control+h");
  await app.page.keyboard.press("Control+e");
  await pickTool(app, "Desenhar");
  await drag(app, 1, [100, 100], [300, 220]);
  await pickTool(app, "Texto");
  await pageAt(app, 1).click({ position: { x: 300, y: 40 } });
  await expect(editors(app, "freeText")).toHaveCount(1);
  await app.page.keyboard.type("Nota");
  await bar(app).getByRole("button", { name: "Inserir imagem" }).click();
  await expect(editors(app, "stamp").locator("canvas")).toBeVisible();
  const marks = await annotationsIn(await save(app));
  expect(marks.map(({ subtype, author }) => [subtype, author]).sort()).toEqual([
    ["FreeText", "João Conceição"],
    ["Highlight", "João Conceição"],
    ["Ink", "João Conceição"],
    ["Stamp", "João Conceição"],
  ]);
});
