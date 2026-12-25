// Só alguns documentos ficam carregados: a aba que há muito não se vê solta o dela, e, quando
// escolhida, volta como estava. A que tem alteração, ou uma busca em curso, não solta nada.

import { MAX_LOADED } from "../src/loaded-tabs";
import { bar, drag, editors, pickTool } from "./annotating";
import { attachment, expect, listing, test, type ViewerApp } from "./app";
import { requestForm } from "./forms";
import { textPdf } from "./pdf";
import {
  area,
  chooseZoom,
  goToPage,
  pageAt,
  pageField,
  readingPoint,
  settle,
  zoomField,
} from "./view";

const text = (app: ViewerApp, words: string) => app.workspace.getByText(words, { exact: true });

/** Quantas vezes a página pediu os bytes do documento `id`. */
const reads = async (app: ViewerApp, id: number) =>
  (await app.calls("document_bytes")).filter(({ args }) => args.documentId === id).length;

/** Os documentos que enchem o limite sem o primeiro. */
const others = Array.from({ length: MAX_LOADED }, (_, index) => ({
  name: `outro-${index + 1}.pdf`,
  bytes: textPdf(`Outro ${index + 1}`, 2),
}));

/** Passa por todos os outros documentos, lendo cada um. */
async function visitOthers(app: ViewerApp): Promise<void> {
  for (const { name } of others) {
    await app.tab(name).click();
    await app.waitForPage();
  }
}

test("a aba que há muito não se vê solta o documento e volta no mesmo ponto", async ({ app }) => {
  await app.launch({
    documents: [
      {
        name: "a.pdf",
        bytes: textPdf("A", 9, { outline: [{ title: "Capítulo", page: 7 }] }),
        listing: listing({ attachments: [attachment()] }),
      },
      ...others,
    ],
    front: "a.pdf",
  });
  await expect(app.tab("a.pdf").locator(".tab-dot")).toBeVisible();
  await expect(app.page.locator(".toast")).toContainText("tem 1 anexo");
  await app.workspace.getByRole("tab", { name: "Sumário" }).click();
  await app.workspace.getByText("Capítulo").click();
  await expect(pageField(app)).toHaveValue("7");
  // O item do sumário traz o zoom dele.
  await chooseZoom(app, "150%");
  await goToPage(app, 4);
  await app.page.mouse.move(700, 500);
  await app.page.mouse.wheel(0, 260);
  await settle(app);
  const before = await readingPoint(app);
  expect(before.page).toBe(4);

  await visitOthers(app);
  await expect.poll(() => app.page.workers().length, "o worker dela se foi").toBe(MAX_LOADED);
  await expect(app.tab("a.pdf").locator(".tab-dot")).toBeVisible();
  await expect(app.page.locator(".tab .tab-name").first()).toHaveText("a.pdf");

  await app.tab("a.pdf").click();
  await expect(text(app, "A, página 4")).toBeVisible();
  await settle(app);
  const after = await readingPoint(app);
  expect(after.page).toBe(before.page);
  expect(after.down).toBeCloseTo(before.down, 2);
  expect(await reads(app, 1)).toBe(2);
  expect(await app.calls("close_document"), "para o Rust, a aba nunca fechou").toHaveLength(0);
  await expect(zoomField(app)).toHaveValue("150%");
  await expect(app.workspace.getByRole("tab", { name: "Sumário" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(app.page.getByText("tem 1 anexo"), "o aviso não se repete").toHaveCount(0);

  await app.page.keyboard.press("Alt+ArrowLeft");
  await expect(pageField(app), "o Voltar ainda sabe de onde se veio").toHaveValue("7");
});

test("a mão ligada volta com a aba, e a tela cheia recebe o documento que se carrega de novo", async ({
  app,
}) => {
  await app.launch({
    documents: [{ name: "a.pdf", bytes: textPdf("A", 9) }, ...others],
    front: "a.pdf",
  });
  await app.page.keyboard.press("h");
  await visitOthers(app);
  await expect.poll(() => app.page.workers().length).toBe(MAX_LOADED);
  await app.page.keyboard.press("F11");
  await app.page.keyboard.press("Alt+1");
  await expect(text(app, "A, página 1")).toBeVisible();
  expect(await reads(app, 1)).toBe(2);
  await expect(area(app)).toHaveClass(/hand/);
  await expect(app.workspace, "os painéis continuam escondidos").not.toHaveClass(/sidebar-open/);
  await app.page.keyboard.press("F11");
  await expect(app.workspace).toHaveClass(/sidebar-open/);
});

test("a aba com um campo preenchido nunca solta o documento", async ({ app }) => {
  await app.launch({
    documents: [{ name: "pedido.pdf", bytes: requestForm() }, ...others],
    front: "pedido.pdf",
  });
  const name = pageAt(app, 1).locator('[name="nome"]');
  await name.fill("Ana de Tal");
  await visitOthers(app);
  await visitOthers(app);
  await app.tab("pedido.pdf").click();
  await expect(name).toHaveValue("Ana de Tal");
  expect(await reads(app, 1)).toBe(1);

  // Salva, ela também fica: o que foi preenchido continua sendo da pessoa.
  await app.page.keyboard.press("Control+s");
  await expect.poll(async () => (await app.calls("save_document")).length).toBe(1);
  await visitOthers(app);
  await app.tab("pedido.pdf").click();
  await expect(name).toHaveValue("Ana de Tal");
  expect(await reads(app, 1)).toBe(1);
});

test("a aba com uma busca aberta fica como está", async ({ app }) => {
  await app.launch({
    documents: [{ name: "a.pdf", bytes: textPdf("A", 9) }, ...others],
    front: "a.pdf",
  });
  await app.page.keyboard.press("Control+f");
  await app.page.keyboard.type("página");
  await expect(app.page.locator(".toolbar")).toContainText("1 de 9");
  await visitOthers(app);
  await app.tab("a.pdf").click();
  await expect(app.page.locator(".toolbar")).toContainText("1 de 9");
  expect(await reads(app, 1)).toBe(1);
});

test("a aba com anotações, ou em que se está anotando, nunca solta o documento", async ({
  app,
}) => {
  await app.launch({
    documents: [{ name: "a.pdf", bytes: textPdf("A", 2) }, ...others],
    front: "a.pdf",
  });
  await app.page.keyboard.press("Control+e");
  await expect(bar(app)).toBeVisible();
  await visitOthers(app);
  await app.tab("a.pdf").click();
  await expect(bar(app), "a barra continua aberta").toBeVisible();

  await pickTool(app, "Desenhar");
  await drag(app, 1, [200, 300], [320, 340]);
  await visitOthers(app);
  await app.tab("a.pdf").click();
  await expect(editors(app, "ink"), "o desenho a meio entrou no documento").toHaveCount(1);
  expect(await reads(app, 1)).toBe(1);
});

test("os marcadores que o Rust não guarda voltam com a aba", async ({ app }) => {
  await app.launch({
    documents: [
      {
        name: "anexo.pdf",
        bytes: textPdf("Anexo", 9, { outline: [{ title: "Capítulo", page: 2 }] }),
        fromAttachment: true,
      },
      ...others,
    ],
    front: "anexo.pdf",
  });
  await goToPage(app, 4);
  await app.page.keyboard.press("Control+b");
  await expect(app.page.locator(".toast-success")).toContainText("Página 4 marcada");
  await visitOthers(app);
  await app.tab("anexo.pdf").click();
  await app.waitForPage();
  expect(await reads(app, 1)).toBe(2);
  await app.workspace.getByRole("tab", { name: "Sumário" }).click();
  await expect(app.workspace.locator(".bookmark-row")).toHaveText(["Página 44"]);
});

test("a aba com anexos marcados fica como está", async ({ app }) => {
  const name = "nota.xml";
  await app.launch({
    documents: [
      {
        name: "a.pdf",
        bytes: textPdf("A", 2),
        listing: listing({
          attachments: [name, "nota 2.xml", "nota 3.xml"].map((each, index) =>
            attachment({ id: index + 1, name: each }),
          ),
        }),
      },
      ...others,
    ],
    front: "a.pdf",
  });
  await app.page.keyboard.press("Control+Shift+A");
  const mark = app.workspace.getByRole("checkbox", { name: `Selecionar ${name}` });
  await mark.click();
  await visitOthers(app);
  await app.tab("a.pdf").click();
  await expect(mark).toBeChecked();
  expect(await reads(app, 1)).toBe(1);
});

test("quem trocou o sumário que o documento pede pelas miniaturas volta às miniaturas", async ({
  app,
}) => {
  const bytes = textPdf("A", 3, {
    pageMode: "UseOutlines",
    outline: [{ title: "Capítulo", page: 2 }],
  });
  await app.launch({ documents: [{ name: "a.pdf", bytes }, ...others], front: "a.pdf" });
  const section = (name: string) => app.workspace.getByRole("tab", { name });
  await expect(section("Sumário")).toHaveAttribute("aria-selected", "true");
  await section("Páginas").click();
  await visitOthers(app);
  await app.tab("a.pdf").click();
  await app.waitForPage();
  expect(await reads(app, 1)).toBe(2);
  await expect(section("Páginas")).toHaveAttribute("aria-selected", "true");
  await settle(app);
  await expect(section("Páginas"), "o pedido do documento não volta a valer").toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("de muitos documentos abertos de uma vez, só alguns se carregam sem ser vistos", async ({
  app,
}) => {
  const many = Array.from({ length: 9 }, (_, index) => ({
    name: `d${index + 1}.pdf`,
    bytes: textPdf(`D${index + 1}`, 2),
  }));
  await app.launch({ documents: many, front: "d9.pdf" });
  await expect.poll(() => app.page.workers().length).toBe(MAX_LOADED);
  await expect(app.page.locator(".tab")).toHaveCount(9);
  await app.tab("d8.pdf").click();
  await expect(text(app, "D8, página 1")).toBeVisible();
  await expect.poll(() => app.page.workers().length).toBe(MAX_LOADED);
});

test("a senha dada uma vez vale para a volta", async ({ app }) => {
  await app.launch({
    documents: [
      { name: "cofre.pdf", bytes: textPdf("Cofre", 3, { password: "segredo" }) },
      ...others,
    ],
    front: "cofre.pdf",
    waitForPage: false,
  });
  await app.page.getByLabel("Senha do documento").fill("segredo");
  await app.page.keyboard.press("Enter");
  await expect(text(app, "Cofre, página 1")).toBeVisible();
  await visitOthers(app);
  await expect.poll(() => app.page.workers().length).toBe(MAX_LOADED);
  await app.tab("cofre.pdf").click();
  await expect(text(app, "Cofre, página 1")).toBeVisible();
  await expect(app.page.getByRole("dialog")).toHaveCount(0);
});
