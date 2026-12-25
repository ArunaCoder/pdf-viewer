import type { Page } from "@playwright/test";
import { getDocument, OPS, type PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";

import { bar, editors, pickTool, png } from "./annotating";
import { expect, test, type ViewerApp } from "./app";
import { BLANK_ZERO, input, line } from "./calculated-form";
import { buildPdf, type PdfSpec, textPdf } from "./pdf";
import { chooseAppearance, chooseView, goToPage, pageAt } from "./view";

declare global {
  interface Window {
    /** Só existe nestes testes: quantas vezes o app abriu a janela de impressão. */
    printRequests: number;
    /** O tipo de cada imagem entregue à impressão e ainda na memória, por endereço. */
    liveImages: Record<string, string>;
  }
}

test.beforeEach(async ({ page }) => {
  // Sem interface não há janela de impressão: o pedido só é contado, e as folhas ficam
  // prontas para o `page.pdf()`, que dispara o `afterprint` como a janela faria ao fechar.
  await page.addInitScript(() => {
    window.printRequests = 0;
    window.print = () => {
      window.printRequests += 1;
    };
    window.liveImages = {};
    const { createObjectURL, revokeObjectURL } = URL;
    URL.createObjectURL = (blob: Blob) => {
      const url = createObjectURL(blob);
      window.liveImages[url] = blob.type;
      return url;
    };
    URL.revokeObjectURL = (url) => {
      delete window.liveImages[url];
      revokeObjectURL(url);
    };
  });
});

const dialog = (app: ViewerApp) => app.page.locator("dialog[open]");
const printRequests = (app: ViewerApp) => app.page.evaluate(() => window.printRequests);
/** Os tipos das imagens que o app segura para imprimir. */
const liveImages = async (app: ViewerApp): Promise<string[]> =>
  Object.values(await app.page.evaluate(() => window.liveImages)).filter((type) =>
    type.startsWith("image/"),
  );
const open = (app: ViewerApp, spec: PdfSpec) =>
  app.launch({ documents: [{ name: "parecer.pdf", bytes: buildPdf(spec) }] });

/** Espera as páginas ficarem prontas e o app pedir a janela de impressão. */
async function waitForPrinter(app: ViewerApp): Promise<void> {
  // O navegador comprime as imagens quando a máquina está ociosa: com ela ocupada, demora.
  await expect.poll(() => printRequests(app), { timeout: 20_000 }).toBe(1);
}

async function confirm(app: ViewerApp): Promise<void> {
  await dialog(app).getByRole("button", { name: "Imprimir" }).click();
  await waitForPrinter(app);
}

interface PrintedImage {
  width: number;
  height: number;
  /** A fração dos pontos que são escuros, e onde eles estão, de 0 a 1. */
  ink: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface PrintedPage {
  width: number;
  height: number;
  text: string;
  image: PrintedImage | null;
}

/** A tinta da imagem da folha; os pontos chegam em RGB, três bytes cada. */
async function printedImage(sheet: PDFPageProxy): Promise<PrintedImage | null> {
  const { fnArray, argsArray } = await sheet.getOperatorList();
  const at = fnArray.indexOf(OPS.paintImageXObject);
  if (at < 0) return null;
  const id = (argsArray[at] as [string])[0];
  const { width, height, data } = await new Promise<{
    width: number;
    height: number;
    data: Uint8Array;
  }>((resolve) => sheet.objs.get(id, resolve));
  let dark = 0;
  let [left, top, right, bottom] = [width, height, 0, 0];
  for (let index = 0; index < width * height; index += 1) {
    if ((data[index * 3] ?? 255) > 100) continue;
    dark += 1;
    left = Math.min(left, index % width);
    right = Math.max(right, index % width);
    top = Math.min(top, Math.floor(index / width));
    bottom = Math.floor(index / width);
  }
  return {
    width,
    height,
    ink: dark / (width * height),
    left: left / width,
    right: right / width,
    top: top / height,
    bottom: bottom / height,
  };
}

/** O que sairia no papel: o PDF que o navegador produz agora, lido fora dele. */
async function printed(page: Page): Promise<PrintedPage[]> {
  const bytes = await page.pdf({ preferCSSPageSize: true });
  const task = getDocument({ data: new Uint8Array(bytes) });
  const document = await task.promise;
  const pages: PrintedPage[] = [];
  for (let number = 1; number <= document.numPages; number += 1) {
    const sheet = await document.getPage(number);
    const { width, height } = sheet.getViewport({ scale: 1 });
    const { items } = await sheet.getTextContent();
    pages.push({
      width: Math.round(width),
      height: Math.round(height),
      text: items.map((item) => ("str" in item ? item.str : "")).join(""),
      image: await printedImage(sheet),
    });
  }
  await task.destroy();
  return pages;
}

const sizes = (pages: PrintedPage[]): string[] =>
  pages.map(({ width, height }) => `${width}x${height}`);

const MIXED: PdfSpec = {
  pages: [
    { lines: ["em pé"] },
    { size: [842, 595], lines: ["deitada"] },
    { size: [842, 1191], lines: ["A3"] },
    { size: [300, 200], lines: ["cartão"] },
  ],
};

test("Ctrl+P imprime uma folha por página, ajustada ao papel, e devolve tudo ao fim", async ({
  app,
}) => {
  await open(app, MIXED);
  const title = await app.page.title();
  await app.page.keyboard.press("Control+p");
  await expect(dialog(app).getByText("Saem 4 páginas.")).toBeVisible();
  await confirm(app);
  expect(await app.page.title(), "o nome do trabalho na fila da impressora").toBe("parecer");

  const pages = await printed(app.page);
  expect(sizes(pages), "A4, na orientação de cada página, sem folha sobrando").toEqual([
    "595x842",
    "842x595",
    "595x842",
    "842x595",
  ]);
  for (const { text, image } of pages) {
    expect(text, "a interface do app não vai para o papel").toBe("");
    expect(image?.ink, "nenhuma folha sai em branco").toBeGreaterThan(0);
  }
  expect(pages[0]?.image?.width, "letra nítida: 300 pontos por polegada").toBeGreaterThan(2400);

  await expect(app.page.locator("#print-sheets")).toHaveCount(0, { timeout: 10_000 });
  expect(await liveImages(app), "as imagens saem da memória").toEqual([]);
  expect(await app.page.title()).toBe(title);
});

test("o diálogo começa na primeira escolha, e Esc o fecha e devolve o foco", async ({ app }) => {
  await open(app, MIXED);
  const { page } = app;
  const button = page.getByRole("button", { name: "Imprimir", exact: true });
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Imprimir" })).toBeVisible();
  await expect(dialog(app).getByLabel("Todas (4 páginas)")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(dialog(app).getByLabel("Página atual (1)")).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(dialog(app)).toHaveCount(0);
  await expect(button, "pelo teclado, ao botão que abriu").toBeFocused();

  await button.click();
  await expect(dialog(app)).toBeVisible();
  await page.keyboard.press("Escape");
  const container = app.workspace.locator(".viewer-container");
  await expect(container, "pelo mouse, ao documento").toBeFocused();
  expect(await printRequests(app)).toBe(0);
});

test("no tamanho real, cada folha tem o tamanho da sua página", async ({ app }) => {
  await open(app, MIXED);
  await app.page.getByRole("button", { name: "Imprimir", exact: true }).click();
  await dialog(app).getByLabel("Tamanho real de cada página").check();
  await confirm(app);
  const pages = await printed(app.page);
  expect(sizes(pages)).toEqual(["595x842", "842x595", "842x1191", "300x200"]);
});

test("a folha escolhida vale para o trabalho", async ({ app }) => {
  await open(app, MIXED);
  await app.page.keyboard.press("Control+p");
  await dialog(app)
    .getByLabel("Folha", { exact: true })
    .selectOption({ label: "Carta (216 × 279 mm)" });
  await confirm(app);
  const pages = await printed(app.page);
  expect(sizes(pages)).toEqual(["612x792", "792x612", "612x792", "792x612"]);
});

test("imprime só as páginas do intervalo e da paridade escolhidos", async ({ app }) => {
  // A largura identifica a página: 310 é a 1, 320 é a 2.
  const pages = Array.from({ length: 9 }, (_, index) => ({
    size: [310 + index * 10, 500] as [number, number],
    lines: [`página ${index + 1}`],
  }));
  await open(app, { pages });
  await app.page.keyboard.press("Control+p");
  const interval = dialog(app).getByLabel("Intervalo de páginas");
  await interval.fill("2-5, 8");
  await expect(dialog(app).getByLabel("Intervalo", { exact: true })).toBeChecked();
  await dialog(app).getByLabel("Quais delas").selectOption("Só as pares");
  await dialog(app).getByLabel("Tamanho real de cada página").check();
  await expect(dialog(app).getByText("Saem 3 páginas.")).toBeVisible();
  await interval.press("Enter");
  await waitForPrinter(app);
  expect(sizes(await printed(app.page))).toEqual(["320x500", "340x500", "380x500"]);
});

test("os números do diálogo são os do documento, e ele diz que páginas do arquivo saem", async ({
  app,
}) => {
  // Folhas i, ii, iii, 1, 2 e 3; a largura identifica a posição: 310 é a primeira.
  await open(app, {
    pages: Array.from({ length: 6 }, (_, index) => ({
      size: [310 + index * 10, 500] as [number, number],
      lines: [`folha ${index + 1}`],
    })),
    pageLabels: "<< /Nums [0 << /S /r >> 3 << /S /D >>] >>",
  });
  await app.page.getByLabel("Página atual").fill("2");
  await app.page.keyboard.press("Enter");
  await app.page.keyboard.press("Control+p");
  const summary = dialog(app).locator(".form-summary");
  await dialog(app).getByLabel("Página atual: 2 (5 de 6)").check();
  await expect(summary).toHaveText("Sai 1 página.");

  const interval = dialog(app).getByLabel("Intervalo de páginas");
  await interval.fill("ii");
  await expect(summary).toHaveText("Sai 1 página: a 2ª do arquivo.");
  await interval.fill("iv");
  await interval.press("Enter");
  await expect(dialog(app).getByRole("alert")).toHaveText(
    "Digite páginas de i a 3, separadas por vírgula. O hífen marca uma faixa.",
  );
  await interval.fill("2-3");
  await expect(summary).toHaveText("Saem 2 páginas: da 5ª à 6ª do arquivo.");
  await dialog(app).getByLabel("Tamanho real de cada página").check();
  await interval.press("Enter");
  await waitForPrinter(app);
  expect(sizes(await printed(app.page))).toEqual(["350x500", "360x500"]);
});

test("a página atual é a que está à vista", async ({ app }) => {
  await open(app, MIXED);
  await app.page.getByLabel("Página atual").fill("2");
  await app.page.keyboard.press("Enter");
  await app.page.keyboard.press("Control+p");
  await dialog(app).getByLabel("Página atual (2)").check();
  await expect(dialog(app).getByText("Sai 1 página.")).toBeVisible();
  await confirm(app);
  expect(sizes(await printed(app.page))).toEqual(["842x595"]);
});

test("intervalo que não existe é explicado, e nada é impresso", async ({ app }) => {
  await open(app, MIXED);
  await app.page.keyboard.press("Control+p");
  const interval = dialog(app).getByLabel("Intervalo de páginas");
  await interval.fill("3-9");
  await dialog(app).getByRole("button", { name: "Imprimir" }).click();
  await expect(dialog(app).getByRole("alert")).toHaveText(
    "Digite páginas de 1 a 4, separadas por vírgula. O hífen marca uma faixa.",
  );
  await expect(interval).toBeFocused();
  await expect(interval).toHaveAttribute("aria-invalid", "true");
  await interval.fill("3");
  await expect(dialog(app).getByRole("alert")).toHaveCount(0);
  await dialog(app).getByLabel("Quais delas").selectOption("Só as pares");
  await dialog(app).getByRole("button", { name: "Imprimir" }).click();
  await expect(dialog(app).getByRole("alert")).toHaveText("Não há página par para imprimir.");
  expect(await printRequests(app)).toBe(0);
});

test("o preenchido e a rotação vão para o papel; a leitura noturna, não", async ({ app }) => {
  await open(app, {
    pages: [
      {
        fields: [{ kind: "text", name: "nome", rect: { x: 60, y: 700, width: 300, height: 24 } }],
      },
    ],
  });
  await app.workspace.locator(".annotationLayer input").fill("José da Conceição");
  await chooseView(app, "Girar à direita");
  await chooseAppearance(app, "Leitura noturna");
  await expect(app.workspace).toHaveClass(/night/);
  await app.page.keyboard.press("Control+p");
  await confirm(app);
  const pages = await printed(app.page);
  expect(sizes(pages), "a folha deita com a vista").toEqual(["842x595"]);
  const image = pages[0]?.image;
  expect(image?.ink, "o texto digitado foi impresso").toBeGreaterThan(0.0001);
  expect(image?.ink, "o papel continua branco").toBeLessThan(0.05);
  // Em pé, o campo está a 16% do topo; com a página girada, a 16% da direita.
  expect(image?.left).toBeGreaterThan(0.8);
  expect(image?.right).toBeLessThan(0.9);
});

test("imprimir sem sair do campo leva ao papel o total calculado", async ({ app }) => {
  const total = {
    readOnly: true,
    scripts: { calculate: 'AFSimple_Calculate("SUM", "parcela");' },
  };
  await open(app, {
    pages: [{ fields: [line("parcela", 0)] }, { fields: [line("total", 0, total)] }],
    calculationOrder: ["total"],
  });
  await input(app, "parcela").fill("1.234,56");
  await app.page.keyboard.press("Control+p");
  await confirm(app);
  const [, sheet] = await printed(app.page);
  expect(sheet?.image?.ink, "o total está na segunda página").toBeGreaterThan(0.0001);
});

test("o total que o formato não mostra também não sai no papel", async ({ app }) => {
  const calculate = 'event.value = getField("parcela").value;';
  const total = line("total", 0, { scripts: { calculate, format: BLANK_ZERO } });
  await open(app, {
    pages: [{ fields: [line("parcela", 0)] }, { fields: [total] }],
    calculationOrder: ["total"],
  });
  await input(app, "parcela").fill("0");
  await app.page.keyboard.press("Control+p");
  await confirm(app);
  const [first, second] = await printed(app.page);
  expect(first?.image?.ink, "a parcela que se escreveu").toBeGreaterThan(0);
  expect(second?.image?.ink).toBe(0);
});

test("o que se anotou e ainda não se salvou sai no papel, em cada página", async ({ app }) => {
  await app.launch({
    documents: [{ name: "parecer.pdf", bytes: buildPdf({ pages: [{}, {}] }) }],
    image: png(400, 200),
  });
  await app.page.keyboard.press("Control+e");
  const insert = async (page: number) => {
    await goToPage(app, page);
    await bar(app).getByRole("button", { name: "Inserir imagem" }).click();
    await expect(pageAt(app, page).locator(".stampEditor canvas")).toBeVisible();
  };
  await insert(1);
  await insert(2);
  await pickTool(app, "Texto");
  await pageAt(app, 2).click({ position: { x: 60, y: 60 } });
  await expect(editors(app, "freeText")).toHaveCount(1);
  await app.page.keyboard.type("Ainda escrevendo");
  await app.page.keyboard.press("Control+p");
  await confirm(app);
  const [first, second] = (await printed(app.page)).map(({ image }) => image);
  expect(first?.ink, "a imagem da primeira página").toBeGreaterThan(0.02);
  expect(second?.ink, "a da segunda").toBeGreaterThan(0.02);
  expect(
    (first?.top ?? 0) - (second?.top ?? 1),
    "e o texto que ainda se escrevia, acima dela",
  ).toBeGreaterThan(0.03);
});

test("a página fotografada sai em JPEG, para o trabalho caber na memória", async ({ app }) => {
  await open(app, { pages: [{ photo: true }, { lines: ["texto"] }] });
  await app.page.keyboard.press("Control+p");
  await confirm(app);
  expect(await liveImages(app)).toEqual(["image/jpeg", "image/png"]);
  expect((await printed(app.page)).map(({ image }) => image?.ink)).not.toContain(0);
});

test("Cancelar para no meio, solta as páginas e deixa imprimir de novo", async ({ app }) => {
  await app.launch({ documents: [{ name: "longo.pdf", bytes: textPdf("Longo", 200) }] });
  await app.page.keyboard.press("Control+p");
  await dialog(app).getByRole("button", { name: "Imprimir" }).click();
  await expect(dialog(app).getByRole("progressbar")).toBeVisible();
  await expect(dialog(app).getByText(/Preparando a página \d+ de 200…/)).toBeVisible();
  await dialog(app).getByRole("button", { name: "Cancelar" }).click();
  await expect(dialog(app)).toHaveCount(0);

  await app.page.keyboard.press("Control+p");
  await dialog(app).getByLabel("Página atual (1)").check();
  await confirm(app);
  expect(await liveImages(app), "só a página do segundo pedido").toHaveLength(1);
});

test("página que não se deixa preparar é dita, e nada é impresso", async ({ app }) => {
  await open(app, MIXED);
  await app.page.evaluate(() => {
    HTMLCanvasElement.prototype.toBlob = (callback) => callback(null);
  });
  await app.page.keyboard.press("Control+p");
  await dialog(app).getByRole("button", { name: "Imprimir" }).click();
  await expect(dialog(app).getByRole("alert")).toHaveText(
    "Não foi possível preparar a página 1 para imprimir.",
  );
  await app.page.keyboard.press("Enter");
  await expect(dialog(app)).toHaveCount(0);
  expect(await printRequests(app)).toBe(0);
});

test("sem permissão do autor, explica e não imprime", async ({ app }) => {
  await open(app, { ...MIXED, permissions: -3904 });
  await app.page.keyboard.press("Control+p");
  await expect(dialog(app).getByText(/não permite imprimi-lo/)).toBeVisible();
  await expect(dialog(app).getByRole("button", { name: "Imprimir" })).toHaveCount(0);
  await app.page.keyboard.press("Enter");
  await expect(dialog(app)).toHaveCount(0);
  expect(await printRequests(app)).toBe(0);
});

test("com permissão só de baixa resolução, avisa e imprime a 150 dpi", async ({ app }) => {
  await open(app, { ...MIXED, permissions: -3900 });
  await app.page.keyboard.press("Control+p");
  await expect(dialog(app).getByText(/só permite imprimir em baixa resolução/)).toBeVisible();
  await confirm(app);
  const pages = await printed(app.page);
  expect(pages[0]?.image?.height).toBe(1754);
});

test("a impressão e a recarga do navegador nunca alcançam a interface", async ({ app }) => {
  await open(app, MIXED);
  await app.page.evaluate(() => {
    window.printRequests = 100;
  });
  for (const key of ["F5", "Control+F5", "Shift+F5"]) await app.page.keyboard.press(key);
  expect(await printRequests(app), "a página não foi recarregada").toBe(100);

  const pages = await printed(app.page);
  expect(pages.map(({ text, image }) => ({ text, image }))).toEqual([{ text: "", image: null }]);

  await app.page.keyboard.press("Control+Shift+P");
  await expect(dialog(app), "o atalho da impressão do sistema também é do app").toHaveCount(1);
  await app.page.keyboard.press("Control+p");
  await expect(dialog(app), "um diálogo só").toHaveCount(1);
});
