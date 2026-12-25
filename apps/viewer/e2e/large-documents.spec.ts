// O PDF grande demais para atravessar inteiro o app lê por faixas, e com ele se faz tudo o que
// se faz com os outros. O daqui tem poucos megabytes: quem diz que ele é grande é o Rust simulado.

import { MAX_LOADED } from "../src/loaded-tabs";
import { annotationsIn, editors, pickTool, save, selectLine, sentBytes } from "./annotating";
import { expect, type FakeDocument, test, type ViewerApp } from "./app";
import { buildPdf, type FormField, type PageSpec, type PdfSpec, textPdf } from "./pdf";
import { firstLines, formValues, savedFile } from "./saved-file";
import { area, goToPage, pageAt, pageField, readingPoint, settle } from "./view";

const PASSWORD = "segredo";
const NAME_FIELD: FormField = {
  kind: "text",
  name: "nome",
  rect: { x: 60, y: 600, width: 300, height: 24 },
};

/** `count` páginas digitalizadas, de quase meio megabyte cada; a primeira tem um campo. */
function scan(count = 16, extra: Partial<PdfSpec> = {}): Buffer {
  const pages = Array.from({ length: count }, (_, index) => ({
    lines: [`Folha ${index + 1}`],
    photo: true,
    fields: index === 0 ? [NAME_FIELD] : [],
  }));
  return buildPdf({ pages, ...extra });
}

const SCAN = scan();
const large = (name: string, bytes = SCAN, extra: Partial<FakeDocument> = {}): FakeDocument => ({
  name,
  bytes,
  ranged: true,
  ...extra,
});

const text = (app: ViewerApp, words: string) => app.workspace.getByText(words, { exact: true });
const dialog = (app: ViewerApp) => app.page.locator("dialog[open]").last();
const nameField = (app: ViewerApp) => app.workspace.locator('[name="nome"]');

/** Quanto do documento `id` a página já pediu, em bytes. */
async function bytesRead(app: ViewerApp, id = 1): Promise<number> {
  const calls = await app.calls("document_range");
  return calls
    .filter(({ args }) => args.documentId === id)
    .reduce((sum, { args }) => sum + Number(args.end) - Number(args.begin), 0);
}

test("a primeira página não espera o arquivo, e a distante traz só o que falta", async ({
  app,
}) => {
  await app.launch({ documents: [large("autos.pdf")] });
  await expect(text(app, "Folha 1")).toBeVisible();
  const before = await bytesRead(app);
  expect(before).toBeGreaterThan(0);
  expect(before, "a maior parte do arquivo fica por ler").toBeLessThan(SCAN.length * 0.7);

  await goToPage(app, 16);
  await expect(text(app, "Folha 16")).toBeInViewport();
  await expect(pageAt(app, 16)).toHaveAttribute("data-loaded", "true");
  expect(await bytesRead(app)).toBeLessThan(SCAN.length);
});

test("a busca acha o que está em página que ainda não se leu", async ({ app }) => {
  await app.launch({ documents: [large("autos.pdf")] });
  await app.page.getByRole("searchbox", { name: "Buscar no documento" }).fill("Folha 16");
  await expect(app.page.locator(".search-count")).toHaveText("1 de 1");
  await expect(pageField(app)).toHaveValue("16");
});

test("com senha, ele abre, e o que se preenche é salvo no original com a mesma senha", async ({
  app,
}) => {
  const bytes = scan(6, { password: PASSWORD, encrypted: true });
  await app.launch({ documents: [large("sigiloso.pdf", bytes)], waitForPage: false });
  await dialog(app).getByLabel("Senha do documento").fill("errada");
  await app.page.keyboard.press("Enter");
  await expect(dialog(app)).toContainText("Senha incorreta");
  await dialog(app).getByLabel("Senha do documento").fill(PASSWORD);
  await app.page.keyboard.press("Enter");
  await app.waitForPage();
  await nameField(app).fill("Ana de Tal");
  const saved = await save(app);
  expect(saved.subarray(0, bytes.length).equals(bytes), "o original continua inteiro").toBe(true);
  expect(await formValues(saved, PASSWORD)).toEqual({ nome: "Ana de Tal" });
});

test("a anotação e o formulário vão para o original, e a leitura continua", async ({ app }) => {
  await app.launch({ documents: [large("autos.pdf")] });
  await nameField(app).fill("Ana de Tal");
  await app.page.keyboard.press("Control+e");
  await pickTool(app, "Realçar");
  await selectLine(app, "Folha 1");
  await expect(editors(app, "highlight")).toHaveCount(1);
  const saved = await save(app);
  expect(saved.subarray(0, SCAN.length).equals(SCAN)).toBe(true);
  expect(await formValues(saved)).toEqual({ nome: "Ana de Tal" });
  expect(await annotationsIn(saved)).toMatchObject([{ page: 1, subtype: "Highlight" }]);
  await goToPage(app, 16);
  await expect(text(app, "Folha 16")).toBeInViewport();
});

test("a cópia leva o que se preencheu", async ({ app }) => {
  await app.launch({ documents: [large("autos.pdf")] });
  await nameField(app).fill("Ana de Tal");
  await app.page.keyboard.press("Control+Shift+S");
  await expect.poll(async () => (await app.calls("save_edited_copy")).length).toBe(1);
  const copy = await sentBytes(app, "save_edited_copy");
  expect(copy.subarray(0, SCAN.length).equals(SCAN)).toBe(true);
  expect(await formValues(copy)).toEqual({ nome: "Ana de Tal" });
});

test("extrair leva as páginas pedidas, lidas ou não", async ({ app }) => {
  await app.launch({ documents: [large("autos.pdf")] });
  await app.page.keyboard.press("Control+Shift+E");
  await dialog(app).getByRole("textbox", { name: "Intervalo de páginas" }).fill("1, 15-16");
  await dialog(app).getByRole("button", { name: "Extrair" }).click();
  const { pdf } = await savedFile(app);
  expect(await firstLines(pdf)).toEqual(["Folha 1", "Folha 15", "Folha 16"]);
});

test("extrair leva também o que está por salvar", async ({ app }) => {
  await app.launch({ documents: [large("autos.pdf")] });
  await nameField(app).fill("Ana de Tal");
  await app.page.keyboard.press("Control+Shift+E");
  await dialog(app).getByRole("textbox", { name: "Intervalo de páginas" }).fill("1, 16");
  await dialog(app).getByRole("button", { name: "Extrair" }).click();
  const { pdf } = await savedFile(app);
  expect(await firstLines(pdf)).toEqual(["Folha 1", "Folha 16"]);
  const fields = await (await pdf.getPage(1)).getAnnotations();
  expect(fields).toMatchObject([{ fieldName: "nome", fieldValue: "Ana de Tal" }]);
});

test("ele se junta com outro PDF", async ({ app }) => {
  await app.launch({
    documents: [large("autos.pdf", scan(3))],
    toJoin: [{ name: "b.pdf", bytes: textPdf("Beta", 1) }],
  });
  await app.page.keyboard.press("Control+Shift+J");
  await dialog(app).getByRole("button", { name: "Adicionar PDFs…" }).click();
  await dialog(app).getByRole("button", { name: "Juntar…" }).click();
  const { pdf } = await savedFile(app);
  expect(await firstLines(pdf)).toEqual(["Folha 1", "Folha 2", "Folha 3", "Beta, página 1"]);
});

test("imprimir uma página distante a lê e a desenha", async ({ app, page }) => {
  await page.addInitScript(() => {
    window.print = () => document.documentElement.setAttribute("data-printed", "");
  });
  await app.launch({ documents: [large("autos.pdf")] });
  const before = await bytesRead(app);
  await page.keyboard.press("Control+p");
  await dialog(app).getByLabel("Intervalo de páginas").fill("1, 14");
  await dialog(app).getByRole("button", { name: "Imprimir" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-printed", "", { timeout: 20_000 });
  await expect(page.locator("#print-sheets img")).toHaveCount(2);
  expect(await bytesRead(app)).toBeGreaterThan(before);
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
});

test("a aba que soltou o documento o lê de novo e volta ao mesmo ponto", async ({ app }) => {
  const others = Array.from({ length: MAX_LOADED }, (_, index) => ({
    name: `outro-${index + 1}.pdf`,
    bytes: textPdf(`Outro ${index + 1}`, 1),
  }));
  await app.launch({ documents: [large("autos.pdf"), ...others], front: "autos.pdf" });
  await goToPage(app, 9);
  await area(app).hover();
  await app.page.mouse.wheel(0, 200);
  await settle(app);
  const before = await readingPoint(app);
  for (const { name } of others) {
    await app.tab(name).click();
    await app.waitForPage();
  }
  await expect.poll(() => app.page.workers().length, "o worker dela se foi").toBe(MAX_LOADED);

  await app.tab("autos.pdf").click();
  await expect(text(app, "Folha 9")).toBeAttached();
  await settle(app);
  const after = await readingPoint(app);
  expect(after.page).toBe(before.page);
  expect(after.down).toBeCloseTo(before.down, 2);
  expect(await app.calls("document_bytes")).toHaveLength(MAX_LOADED + 2);
});

test("o arquivo que muda no disco se lê até o fim como estava, e a versão nova toma o lugar", async ({
  app,
}) => {
  await app.launch({ documents: [large("autos.pdf")] });
  const next = buildPdf({
    pages: Array.from({ length: 16 }, (_, index) => ({
      lines: [`Nova ${index + 1}`],
      photo: true,
    })),
  });
  await app.writeFile("autos.pdf", next);
  await goToPage(app, 12);
  await expect(text(app, "Folha 12"), "o app ainda não conferiu o arquivo").toBeInViewport();

  await app.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(text(app, "Nova 12")).toBeInViewport();
  await goToPage(app, 16);
  await expect(text(app, "Nova 16")).toBeInViewport();
});

test("com páginas de tamanhos diferentes, a rolagem não anda sozinha", async ({ app }) => {
  const pages = Array.from(
    { length: 14 },
    (_, index): PageSpec => ({
      lines: [`Folha ${index + 1}`],
      photo: true,
      size: index % 2 === 0 ? [400, 300] : [595, 1400],
    }),
  );
  await app.launch({
    documents: [
      large("plantas.pdf", buildPdf({ pages }), {
        view: {
          page: 10,
          left: 0,
          top: 700,
          zoom: "auto",
          rotation: 0,
          scrollMode: "vertical",
          spreadMode: "none",
          sidebar: true,
          drawer: false,
        },
      }),
    ],
  });
  await expect(pageField(app)).toHaveValue("10");
  await settle(app);
  const point = await readingPoint(app);
  expect(point.page).toBe(10);
  expect(point.down, "o meio da página").toBeCloseTo(0.5, 1);

  const height = () => area(app).evaluate(({ scrollHeight }) => scrollHeight);
  const before = await height();
  for (const page of [2, 7, 14]) {
    await goToPage(app, page);
    await expect(text(app, `Folha ${page}`)).toBeInViewport();
  }
  expect(await height(), "nenhuma página se revelou de outro tamanho").toBe(before);
});

test("o arquivo danificado, que se varre inteiro, abre e se lê", async ({ app }) => {
  const broken = SCAN.toString("latin1")
    // A tabela não está onde o arquivo diz, e as imagens não acabam onde dizem.
    .replace(/startxref\n\d+/, "startxref\n5")
    .replaceAll("/Length 480000", "/Length 479000");
  await app.launch({ documents: [large("danificado.pdf", Buffer.from(broken, "latin1"))] });
  await expect(text(app, "Folha 1")).toBeVisible();
  await goToPage(app, 16);
  await expect(text(app, "Folha 16")).toBeInViewport();
  await expect(pageAt(app, 16)).toHaveAttribute("data-loaded", "true");
});

test("a aba que se fecha no meio de um pedido não deixa nada para trás", async ({ app }) => {
  await app.launch({
    documents: [large("autos.pdf"), { name: "outro.pdf", bytes: textPdf("Outro", 1) }],
    front: "autos.pdf",
    delays: { document_range: 400 },
    waitForPage: false,
  });
  // Ainda sem a primeira página.
  await expect.poll(async () => (await app.calls("document_range")).length).toBeGreaterThan(0);
  await app.page.keyboard.press("Control+w");
  await app.waitForPage();
  await expect.poll(() => app.page.workers().length, "o worker dela se foi").toBe(1);
  const asked = (await app.calls("document_range")).length;
  await app.page.waitForTimeout(900);
  expect(await app.calls("document_range"), "ninguém pede mais nada").toHaveLength(asked);
  await expect(app.page.locator(".toast")).toHaveCount(0);
});

test("fechada enquanto lê uma página distante, a aba também se desfaz", async ({ app }) => {
  await app.launch({ documents: [large("autos.pdf")], delays: { document_range: 150 } });
  const before = (await app.calls("document_range")).length;
  await goToPage(app, 16);
  await expect.poll(async () => (await app.calls("document_range")).length).toBeGreaterThan(before);
  await app.page.keyboard.press("Control+w");
  await expect(app.page.locator(".welcome")).toBeVisible();
  await expect.poll(() => app.page.workers().length).toBe(0);
  await expect(app.page.locator(".toast")).toHaveCount(0);
});

test("se uma faixa não vem ao abrir, a aba diz e deixa tentar de novo", async ({ app }) => {
  await app.launch({
    documents: [large("autos.pdf")],
    failures: { document_range: "internal" },
    waitForPage: false,
  });
  await expect(app.workspace.getByRole("alert")).toContainText("Ocorreu um erro interno");
  await expect.poll(() => app.page.workers().length, "nada fica à espera dela").toBe(0);
  await app.page.evaluate(() => window.recoverRust("document_range"));
  await app.workspace.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(text(app, "Folha 1")).toBeVisible();
});

test("se uma faixa deixa de vir durante a leitura, a pessoa é avisada", async ({ app }) => {
  await app.launch({ documents: [large("autos.pdf")] });
  await app.page.evaluate(() => window.breakRust("document_range", "internal"));
  await goToPage(app, 16);
  await expect(app.page.locator(".toast-error")).toHaveText(
    /Uma parte de autos\.pdf não pôde ser lida/,
  );
  await goToPage(app, 1);
  await expect(text(app, "Folha 1"), "o que já se leu continua").toBeInViewport();
  await app.page.keyboard.press("Control+w");
  await expect.poll(() => app.page.workers().length).toBe(0);
});
