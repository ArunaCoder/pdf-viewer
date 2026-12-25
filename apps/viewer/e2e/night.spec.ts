import type { Locator } from "@playwright/test";

import { selectLine } from "./annotating";
import { expect, test, type ViewerApp } from "./app";
import { buildPdf, type PageSpec, type Rect } from "./pdf";
import { contrastIn, difference, extremes, luminance, type Pixel, pixelsAt } from "./pixels";
import { chooseAppearance, chooseView, chooseZoom, pageAt, settle } from "./view";

const SHEET = { width: 595, height: 842 };
const PHOTO: Rect = { x: 60, y: 560, width: 200, height: 150 };
const GROUPED: Rect = { x: 330, y: 560, width: 200, height: 150 };
const SCAN: Rect = { x: 60, y: 380, width: 200, height: 150 };
/** Girada de 20° em volta do canto de baixo, à esquerda. */
const TILTED: Rect = { x: 380, y: 380, width: 150, height: 100 };
/** O papel da leitura noturna, com folga: a luminância dele é 0,011. */
const DARK = 0.05;
/** O que a composição da tela arredonda, canal a canal. */
const ROUNDING = 4;

const illustrated: PageSpec = {
  lines: ["Vistoria do imóvel"],
  pictures: [
    { rect: PHOTO, kind: "photo" },
    { rect: GROUPED, kind: "photo", grouped: true },
    { rect: SCAN, kind: "scan" },
    { rect: TILTED, kind: "photo", tilt: 20 },
  ],
};

async function open(app: ViewerApp, page: PageSpec, reading: Record<string, unknown> = {}) {
  await app.launch({
    documents: [{ name: "laudo.pdf", bytes: buildPdf({ pages: [page] }) }],
    settings: { reading: { sidebar: false, ...reading } },
  });
  await expect(pageAt(app, 1).locator(".textLayer span").first()).toBeVisible();
  await settle(app);
}

const toggleNight = (app: ViewerApp) => chooseAppearance(app, "Leitura noturna");

/** Um retângulo da página em pé, na janela, com `gap` pontos de folga para dentro. */
async function onScreen(target: Locator, rect: Rect, gap = 0): Promise<Rect> {
  const box = await target.boundingBox();
  if (!box) throw new Error("the page is not on the screen");
  const scale = box.width / SHEET.width;
  return {
    x: Math.round(box.x + rect.x * scale) + gap,
    y: Math.round(box.y + (SHEET.height - rect.y - rect.height) * scale) + gap,
    width: Math.round(rect.width * scale) - 2 * gap,
    height: Math.round(rect.height * scale) - 2 * gap,
  };
}

/** Uma faixa de dois pontos em cada lado do trecho, a um ponto dele. */
function around({ x, y, width, height }: Rect): Rect[] {
  return [
    { x, y: y - 3, width, height: 2 },
    { x, y: y + height + 1, width, height: 2 },
    { x: x - 3, y, width: 2, height },
    { x: x + width + 1, y, width: 2, height },
  ];
}

const brightest = (pixels: readonly Pixel[] = []) => luminance(extremes(pixels).brightest);

test("o atalho liga e desliga a leitura noturna, e o menu o mostra", async ({ app }) => {
  await open(app, { lines: ["Vistoria"] });
  const { page } = app;
  await page.keyboard.press("Control+Shift+n");
  await expect(app.workspace).toHaveClass(/night/);
  await page.getByRole("button", { name: "Aparência" }).click();
  const item = page.getByRole("menuitemcheckbox", { name: "Leitura noturna" });
  await expect(item).toBeChecked();
  await expect(item).toContainText("Ctrl+Shift+N");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+Shift+n");
  await expect(app.workspace).not.toHaveClass(/night/);
});

test("na leitura noturna a fotografia fica como é, e a página digitalizada escurece", async ({
  app,
}) => {
  await open(app, illustrated);
  const page = pageAt(app, 1);
  const photos = [
    await onScreen(page, PHOTO, 2),
    await onScreen(page, GROUPED, 2),
    // O meio da fotografia inclinada.
    await onScreen(page, { x: TILTED.x + 30, y: TILTED.y + 60, width: 40, height: 30 }),
  ];
  const scan = await onScreen(page, SCAN, 2);
  const byDay = await pixelsAt(app, [...photos, scan]);

  await toggleNight(app);
  const dark = [
    ...around(await onScreen(page, PHOTO)),
    ...around(await onScreen(page, GROUPED)),
    // O canto da caixa em volta da inclinada, que é papel.
    await onScreen(page, { x: TILTED.x - 30, y: TILTED.y + 5, width: 20, height: 20 }),
  ];
  const byNight = await pixelsAt(app, [...photos, scan, ...dark]);
  for (const index of photos.keys()) {
    const change = difference(byDay[index] ?? [], byNight[index] ?? []);
    expect(change, `fotografia ${index + 1}`).toBeLessThan(ROUNDING);
  }
  const { darkest } = extremes(byNight[photos.length] ?? []);
  expect(luminance(darkest), "o papel digitalizado escurece").toBeLessThan(DARK);
  expect(contrastIn(byNight[photos.length] ?? []), "e a letra clareia").toBeGreaterThan(4.5);
  for (const [index, pixels] of byNight.slice(photos.length + 1).entries()) {
    expect(brightest(pixels), `papel em volta, trecho ${index + 1}`).toBeLessThan(DARK);
  }

  await toggleNight(app);
  const again = await pixelsAt(app, [...photos, scan]);
  expect(difference(byDay.flat(), again.flat()), "desligada, tudo volta").toBeLessThan(ROUNDING);
  await expect(page.locator(".night-photo")).toHaveCount(0);
});

test("a fotografia continua no lugar com a página girada e ampliada", async ({ app }) => {
  await open(app, illustrated, { nightMode: true });
  const page = pageAt(app, 1);
  /** Quanto o trecho muda quando a leitura noturna é desligada. */
  const change = async (clip: Rect): Promise<number> => {
    const [byNight = []] = await pixelsAt(app, [clip]);
    await toggleNight(app);
    const [byDay = []] = await pixelsAt(app, [clip]);
    await toggleNight(app);
    return difference(byDay, byNight);
  };

  await chooseView(app, "Girar à direita");
  await expect(page.locator(".night-photo")).toHaveCount(3);
  await settle(app);
  const box = await page.boundingBox();
  if (!box) throw new Error("the page is not on the screen");
  const scale = box.width / SHEET.height;
  // Com a página deitada, a altura do PDF corre da esquerda para a direita.
  const lying = {
    x: Math.round(box.x + PHOTO.y * scale) + 2,
    y: Math.round(box.y + PHOTO.x * scale) + 2,
    width: Math.round(PHOTO.height * scale) - 4,
    height: Math.round(PHOTO.width * scale) - 4,
  };
  expect(await change(lying), "girada").toBeLessThan(ROUNDING);

  await chooseView(app, "Girar à esquerda");
  await chooseZoom(app, "400%");
  await page.locator(".textLayer").evaluate((layer) => layer.scrollIntoView());
  await settle(app);
  await expect(
    page.locator(".canvasWrapper canvas:not(.night-photo)"),
    "a página inteira e o desenho mais fino da parte à vista",
  ).toHaveCount(2);
  const large = await onScreen(page, { x: PHOTO.x + 10, y: 660, width: 90, height: 40 });
  expect(await change(large), "ampliada").toBeLessThan(ROUNDING);
});

test("uma página por vez, na leitura e na apresentação, a fotografia também fica como é", async ({
  app,
}) => {
  await app.launch({
    documents: [
      { name: "laudo.pdf", bytes: buildPdf({ pages: [illustrated, illustrated, illustrated] }) },
    ],
    settings: { reading: { sidebar: false } },
  });
  const { page } = app;
  await chooseView(app, "Uma página por vez");
  /** A fotografia e um trecho de papel da página `number`, como estão na tela. */
  const seen = async (number: number): Promise<Pixel[][]> => {
    const sheet = pageAt(app, number);
    await expect(sheet.locator(".textLayer span").first()).toBeVisible();
    await settle(app);
    return pixelsAt(app, [
      await onScreen(sheet, PHOTO, 2),
      await onScreen(sheet, { x: 60, y: 60, width: 100, height: 60 }),
    ]);
  };
  const present = async (): Promise<void> => {
    await page.keyboard.press("Control+l");
    await expect(page.locator(".shell")).toHaveClass(/presenting/);
  };
  const [read = []] = await seen(1);
  await present();
  const [presented = []] = await seen(1);
  await page.keyboard.press("Escape");

  await toggleNight(app);
  for (const [mode, byDay] of [
    ["na leitura", read],
    ["na apresentação", presented],
  ] as const) {
    if (byDay === presented) await present();
    // A página seguinte é desenhada antes de ser mostrada.
    for (const [key, number] of [
      ["Home", 1],
      ["ArrowRight", 2],
      ["ArrowRight", 3],
      ["ArrowLeft", 2],
    ] as const) {
      await page.keyboard.press(key);
      const [photo = [], paper = []] = await seen(number);
      const where = `${mode}, página ${number}`;
      expect(difference(byDay, photo), `fotografia ${where}`).toBeLessThan(ROUNDING);
      expect(brightest(paper), `papel ${where}`).toBeLessThan(DARK);
    }
  }
});

test("a miniatura escurece com a página e poupa a mesma fotografia", async ({ app }) => {
  await open(app, illustrated, { sidebar: true });
  const thumb = app.workspace.locator(".thumb-frame.ready").first();
  await expect(thumb).toBeVisible();
  const clips = [
    await onScreen(thumb, PHOTO, 2),
    await onScreen(thumb, { x: 60, y: 60, width: 400, height: 200 }),
  ];
  const [photo = []] = await pixelsAt(app, clips);
  await toggleNight(app);
  const [spared = [], paper = []] = await pixelsAt(app, clips);
  expect(difference(photo, spared)).toBeLessThan(ROUNDING);
  expect(brightest(paper)).toBeLessThan(DARK);
});

test("o que está escrito num campo do formulário se lê de dia e na leitura noturna", async ({
  app,
}) => {
  const at = (y: number): Rect => ({ x: 60, y, width: 200, height: 24 });
  await open(app, {
    lines: ["Requerimento"],
    fields: [
      { kind: "text", name: "nome", rect: at(700), value: "Município" },
      { kind: "choice", name: "região", rect: at(660), options: ["Sul", "Norte"], value: "Sul" },
      {
        kind: "choice",
        name: "porte",
        rect: { ...at(580), height: 60 },
        options: ["Pequeno", "Médio", "Grande"],
        value: "Pequeno",
        list: true,
      },
    ],
  });
  const page = pageAt(app, 1);
  const names = ["campo de texto", "lista que se abre", "caixa de lista"];
  const clips = [
    await onScreen(page, at(700), 4),
    await onScreen(page, at(660), 4),
    // Só a opção que não está marcada: a marcada tem o fundo do sistema.
    await onScreen(page, { x: 62, y: 600, width: 100, height: 12 }),
  ];
  for (const mode of ["de dia", "à noite"]) {
    for (const [index, pixels] of (await pixelsAt(app, clips)).entries()) {
      expect(contrastIn(pixels), `${names[index]}, ${mode}`).toBeGreaterThan(4.5);
    }
    await toggleNight(app);
  }
});

test("a palavra encontrada se lê, e um contorno distingue a ocorrência atual", async ({ app }) => {
  await open(app, { lines: ["Limite global", "Limite anual"] });
  await app.page.getByRole("searchbox", { name: "Buscar no documento" }).fill("limite");
  const matches = pageAt(app, 1).locator(".textLayer .highlight");
  await expect(matches).toHaveCount(2);
  await expect(matches.first()).toHaveClass(/selected/);
  const clips: Rect[] = [];
  for (const match of await matches.all()) {
    const box = await match.boundingBox();
    if (!box) throw new Error("the match is not on the screen");
    const [x, y] = [Math.round(box.x), Math.round(box.y)];
    const [width, height] = [Math.round(box.width), Math.round(box.height)];
    clips.push(
      { x: x + 3, y: y + 3, width: width - 6, height: height - 6 },
      // A borda da esquerda, com o papel de fora.
      { x: x - 5, y: y + 6, width: 7, height: height - 12 },
    );
  }
  for (const mode of ["de dia", "à noite"]) {
    const [current = 0, ring = 0, other = 0, edge = 0] = (await pixelsAt(app, clips)).map(
      contrastIn,
    );
    expect(current, `a palavra atual, ${mode}`).toBeGreaterThan(4.5);
    expect(other, `a outra palavra, ${mode}`).toBeGreaterThan(4.5);
    expect(ring, `o contorno da atual, ${mode}`).toBeGreaterThan(3);
    expect(edge, `a outra, sem contorno, ${mode}`).toBeLessThan(2);
    await toggleNight(app);
  }
});

test("os realces de cada cor continuam distintos na leitura noturna, com a letra legível", async ({
  app,
}) => {
  const colors: Array<[number, number, number]> = [
    [1, 0.925, 0.361],
    [0.561, 0.941, 0.643],
    [0.6, 0.839, 1],
    [1, 0.702, 0.863],
    [1, 0.753, 0.471],
  ];
  const at = (line: number): Rect => ({ x: 60, y: 768 - 18 * line, width: 120, height: 15 });
  await open(app, {
    lines: ["Realce feito agora", ...colors.map((_, index) => `Realce do arquivo ${index + 1}`)],
    marks: colors.map((color, index) => ({
      subtype: "Highlight" as const,
      color,
      rect: at(index + 1),
    })),
  });
  await selectLine(app, "Realce feito agora");
  await app.page.keyboard.press("Control+h");
  const page = pageAt(app, 1);
  await expect(page.locator(".canvasWrapper svg.highlight")).toHaveCount(1);
  await toggleNight(app);
  await app.page.mouse.move(5, 5);

  const clips: Rect[] = [];
  for (const line of [0, 1, 2, 3, 4, 5]) {
    clips.push(await onScreen(page, { ...at(line), width: 60 }, 3));
  }
  const lines = await pixelsAt(app, clips);
  for (const [line, pixels] of lines.entries()) {
    expect(contrastIn(pixels), `letra da linha ${line + 1}`).toBeGreaterThan(4.5);
  }
  const [fresh = [0, 0, 0], ...saved] = lines.map((pixels) => extremes(pixels).darkest);
  for (const [index, one] of saved.entries()) {
    for (const other of saved.slice(index + 1)) {
      expect(difference([one], [other]), `${one} e ${other}`).toBeGreaterThan(15);
    }
  }
  const nearest = saved.map((color) => difference([fresh], [color]));
  expect(nearest.indexOf(Math.min(...nearest)), "o amarelo feito agora é o do arquivo").toBe(0);
});
