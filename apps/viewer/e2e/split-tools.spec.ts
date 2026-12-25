// As ferramentas que marcam alguma coisa num documento, com dois na tela: zoom por área, copiar
// região e escolher páginas. Cada uma vale só no documento em que a pessoa a usa.

import type { Locator } from "@playwright/test";

import { expect, test, type ViewerApp } from "./app";
import { copiedImage } from "./copied-image";
import { buildPdf, textPdf } from "./pdf";
import { firstLines, savedFile } from "./saved-file";
import { beside, boxOf, divide, expectSides, reading, side } from "./split";
import { goToPage, readingPoint, settle } from "./view";

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

const minuta = { name: "minuta.pdf", bytes: textPdf("Minuta", 9) };
const parecer = { name: "parecer.pdf", bytes: textPdf("Parecer", 6) };
/** Depois da divisão, `parecer.pdf` está à esquerda, em uso, e `minuta.pdf`, à direita. */
const documents = [minuta, parecer];

type Point = readonly [number, number];

const firstPage = (app: ViewerApp, name: string): Locator =>
  side(app, name).locator('.page[data-page-number="1"]');
const hint = (app: ViewerApp, name: string): Locator => side(app, name).locator(".area-hint");
const thumb = (app: ViewerApp, name: string, page: number): Locator =>
  side(app, name).locator(`.thumb[data-page="${page}"]`);
const dialog = (app: ViewerApp): Locator => app.page.locator("dialog[open]").last();

/** Começa a arrastar na primeira página de `name`, e deixa o botão apertado. */
async function startDrag(app: ViewerApp, name: string, from: Point, to: Point): Promise<void> {
  const { x, y } = await boxOf(firstPage(app, name));
  await app.page.mouse.move(x + from[0], y + from[1]);
  await app.page.mouse.down();
  await app.page.mouse.move(x + to[0], y + to[1], { steps: 6 });
}

async function dragOn(app: ViewerApp, name: string, from: Point, to: Point): Promise<void> {
  await startDrag(app, name, from, to);
  await app.page.mouse.up();
}

/** O tamanho e o ponto da leitura do documento `name`. */
async function placeOf(app: ViewerApp, name: string) {
  await settle(app, reading(app, name));
  const { width } = await boxOf(firstPage(app, name));
  return { width, ...(await readingPoint(app, reading(app, name))) };
}

/** Nenhum dos dois lados está à espera de uma área, nem guarda marca de uma. */
async function expectDropped(app: ViewerApp): Promise<void> {
  await expect(app.page.locator(".area-hint, .area-mark, .viewer-container.picking")).toHaveCount(
    0,
  );
}

/** Do documento da esquerda, em uso, ao da direita, passando pelos botões da divisão. */
async function passByKeyboard(app: ViewerApp): Promise<void> {
  await app.page.keyboard.press("F6");
  await app.page.keyboard.press("F6");
}

const selected = (app: ViewerApp): Promise<string> =>
  app.page.evaluate(() => String(document.getSelection()));

test("o zoom por área amplia o lado em que se marcou, e só ele", async ({ app }) => {
  await app.launch({ documents });
  await divide(app);
  await side(app, "minuta.pdf").locator(".split-name").click();
  await expectSides(app, "minuta.pdf", "parecer.pdf");
  const [before, other] = [await placeOf(app, "minuta.pdf"), await placeOf(app, "parecer.pdf")];

  await app.page.keyboard.press("z");
  await expect(hint(app, "minuta.pdf")).toContainText("Arraste sobre a área a ampliar");
  await expect(hint(app, "parecer.pdf")).toHaveCount(0);
  const line = side(app, "minuta.pdf").getByText("Minuta, página 1");
  const [sheet, title] = [await boxOf(firstPage(app, "minuta.pdf")), await boxOf(line)];
  const [left, top] = [title.x - sheet.x, title.y - sheet.y];
  await dragOn(app, "minuta.pdf", [left - 4, top - 10], [left + title.width + 4, top + 30]);
  await expectDropped(app);
  await expect
    .poll(async () => (await boxOf(firstPage(app, "minuta.pdf"))).width / before.width)
    .toBeGreaterThan(3);
  await settle(app, reading(app, "minuta.pdf"));
  const [shown, room] = [await boxOf(line), await boxOf(reading(app, "minuta.pdf"))];
  const middle = shown.x + shown.width / 2 - (room.x + room.width / 2);
  expect(Math.abs(middle), "o que se marcou fica no meio do lado dele").toBeLessThan(20);
  expect(await placeOf(app, "parecer.pdf")).toEqual(other);
  await expectSides(app, "minuta.pdf", "parecer.pdf");
});

test("passar ao outro lado no meio da escolha a encerra, sem ampliar nenhum dos dois", async ({
  app,
}) => {
  await app.launch({ documents });
  await divide(app);
  const places = async () => [await placeOf(app, "parecer.pdf"), await placeOf(app, "minuta.pdf")];
  const before = await places();

  // Pelo teclado, com o retângulo pela metade.
  await app.page.keyboard.press("z");
  await expect(hint(app, "parecer.pdf")).toBeVisible();
  await startDrag(app, "parecer.pdf", [80, 100], [260, 240]);
  await expect(side(app, "parecer.pdf").locator(".area-mark")).toBeVisible();
  await passByKeyboard(app);
  await expectSides(app, "minuta.pdf", "parecer.pdf");
  await expectDropped(app);
  await app.page.mouse.up();
  expect(await places()).toEqual(before);
  expect(await selected(app), "o fim do arrasto não seleciona nada").toBe("");

  // Pelo mouse: o arrasto no outro documento já é dele, e seleciona o texto.
  await app.page.keyboard.press("z");
  await expect(hint(app, "minuta.pdf")).toBeVisible();
  const line = await boxOf(side(app, "parecer.pdf").getByText("Parecer, página 1"));
  await app.page.mouse.move(line.x + 1, line.y + line.height / 2);
  await app.page.mouse.down();
  await app.page.mouse.move(line.x + line.width - 1, line.y + line.height / 2, { steps: 6 });
  await app.page.mouse.up();
  await expectSides(app, "parecer.pdf", "minuta.pdf");
  await expectDropped(app);
  expect(await selected(app)).toContain("página");
  expect(await places()).toEqual(before);
});

test("a região copiada é do documento em que se marcou, também com o arrasto indo além dele", async ({
  app,
}) => {
  // No mesmo lugar em que um tem texto, o outro só tem papel.
  const blank = { name: "em-branco.pdf", bytes: buildPdf({ pages: [{ lines: ["Topo"] }] }) };
  await app.launch({ documents: [parecer, blank] });
  await divide(app);
  const { page } = app;
  const copied = page.locator(".toast-success", { hasText: "Região copiada como imagem." });
  const area: [Point, Point] = [
    [100, 160],
    [300, 260],
  ];

  await side(app, "parecer.pdf").locator(".split-name").click();
  await page.keyboard.press("Control+Shift+C");
  await expect(hint(app, "parecer.pdf")).toContainText("Arraste sobre a região a copiar");
  await dragOn(app, "parecer.pdf", ...area);
  await expect(copied).toHaveCount(1);
  expect((await copiedImage(app)).inked, "à direita há texto").toBeGreaterThan(200);
  await copied.getByRole("button", { name: "Fechar" }).click();
  await expect(copied).toHaveCount(0);

  // Do que está à esquerda até o meio do outro.
  await side(app, "em-branco.pdf").locator(".split-name").click();
  await page.keyboard.press("Control+Shift+C");
  await expect(hint(app, "em-branco.pdf")).toBeVisible();
  const [mine, other] = [
    await boxOf(firstPage(app, "em-branco.pdf")),
    await boxOf(firstPage(app, "parecer.pdf")),
  ];
  await dragOn(app, "em-branco.pdf", area[0], [other.x + 300 - mine.x, area[1][1]]);
  await expect(copied).toHaveCount(1);
  await expectSides(app, "em-branco.pdf", "parecer.pdf");
  const { width, height, inked } = await copiedImage(app);
  expect(inked, "do outro não veio nada").toBe(0);
  expect(width / height, "vai até a beira da página dele").toBeCloseTo(
    (mine.width - area[0][0]) / (area[1][1] - area[0][1]),
    1,
  );
  expect(await selected(app)).toBe("");
});

test("o Enter copia a página inteira do documento em uso, e trocar de lado antes dele a larga", async ({
  app,
}) => {
  const pages = [{ lines: ["Deitado"], size: [842, 595] as [number, number] }];
  const wide = { name: "deitado.pdf", bytes: buildPdf({ pages }) };
  await app.launch({ documents: [wide, parecer] });
  await divide(app);
  await app.page.keyboard.press("Control+Shift+C");
  await expect(hint(app, "parecer.pdf")).toBeVisible();
  await passByKeyboard(app);
  await expectSides(app, "deitado.pdf", "parecer.pdf");
  await expectDropped(app);
  await app.page.keyboard.press("Enter");
  await app.page.keyboard.press("Control+Shift+C");
  await expect(hint(app, "deitado.pdf")).toBeVisible();
  await app.page.keyboard.press("Enter");
  await expect(app.page.locator(".toast-success")).toHaveCount(1);
  const { width, height } = await copiedImage(app);
  expect(width / height, "a folha deitada").toBeCloseTo(842 / 595, 1);
});

test("as páginas escolhidas são de cada lado, e “Extrair…” tira as do documento dele", async ({
  app,
}) => {
  await app.launch({ documents });
  await divide(app);
  const { page } = app;
  const multiple = { modifiers: ["ControlOrMeta" as const] };
  const count = (name: string) => side(app, name).locator(".thumb-count");
  await page.keyboard.press("F4");
  await thumb(app, "parecer.pdf", 2).click(multiple);
  await thumb(app, "parecer.pdf", 3).click(multiple);
  await expect(count("parecer.pdf")).toHaveText("2 selecionadas");

  // No outro, sem páginas escolhidas, o comando fala da página em que ele está.
  await side(app, "minuta.pdf").locator(".split-name").click();
  await goToPage(app, 7);
  await page.keyboard.press("Control+Shift+E");
  await expect(dialog(app).getByRole("radio", { name: "Página atual (7)" })).toBeChecked();
  await expect(dialog(app).getByRole("radio", { name: "selecionadas" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog(app)).toHaveCount(0);

  await page.keyboard.press("F4");
  await thumb(app, "minuta.pdf", 5).click(multiple);
  await expect(count("minuta.pdf")).toHaveText("1 selecionada");
  await expect(count("parecer.pdf"), "a escolha de um não mexe na do outro").toHaveText(
    "2 selecionadas",
  );

  // O botão é do lado em que está, mesmo com o outro em uso.
  await expectSides(app, "minuta.pdf", "parecer.pdf");
  await beside(app).getByRole("button", { name: "Extrair as páginas selecionadas" }).click();
  await expect(
    dialog(app).getByRole("radio", { name: "Páginas selecionadas (2-3)" }),
  ).toBeChecked();
  await dialog(app).getByRole("button", { name: "Extrair" }).click();
  const { headers, pdf } = await savedFile(app);
  expect(headers).toEqual({ origins: "document:2", pages: "2-3" });
  expect(await firstLines(pdf)).toEqual(["Parecer, página 2", "Parecer, página 3"]);
  await expect(count("minuta.pdf")).toHaveText("1 selecionada");
});

test("à espera da região, o Enter num botão da divisão é do botão", async ({ app }) => {
  await app.launch({ documents });
  await divide(app);
  await app.page.keyboard.press("Control+Shift+C");
  await expect(hint(app, "parecer.pdf")).toBeVisible();
  await app.page.keyboard.press("F6");
  const together = app.page.getByRole("button", { name: "Rolar juntos" });
  await expect(together).toBeFocused();
  await app.page.keyboard.press("Enter");
  await expect(together).toHaveAttribute("aria-pressed", "true");
  await expect(app.page.locator(".toast-success")).toHaveCount(0);
  await expect(hint(app, "parecer.pdf"), "a escolha continua à espera").toBeVisible();
  await app.page.keyboard.press("Escape");
  await expectDropped(app);
});
