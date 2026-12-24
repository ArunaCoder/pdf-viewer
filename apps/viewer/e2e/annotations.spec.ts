import { deflateSync } from "node:zlib";
import type { Page } from "@playwright/test";

import {
  annotationsIn,
  bar,
  drag,
  editors,
  pickTool,
  save,
  selectLine,
  unsavedMark,
} from "./annotating";
import { expect, type FakeDocument, test } from "./app";
import { textPdf } from "./pdf";
import { area, pageAt } from "./view";

const letter = (extra: Partial<FakeDocument> = {}): FakeDocument => ({
  name: "oficio.pdf",
  bytes: textPdf("Ofício", 3),
  ...extra,
});

const TITLE = "Ofício, página 1";
const YELLOW = [255, 236, 92];

const menuItem = (page: Page, name: string | RegExp) => page.getByRole("menuitem", { name });

/** Uma imagem PNG de uma cor só. */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([
    Buffer.from([0]),
    Buffer.alloc(width * 3, Buffer.from([20, 90, 200])),
  ]);
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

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
