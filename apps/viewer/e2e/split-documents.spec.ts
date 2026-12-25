// O que cada documento já fazia sozinho, com dois na tela: tela cheia, anotação, formulário,
// salvar, avisos, painéis, senha, o arquivo que muda no disco e o limite de documentos carregados.

import { MAX_LOADED } from "../src/loaded-tabs";
import { annotationsIn, bar, editors, pickTool, save, selectLine, unsavedMark } from "./annotating";
import { attachment, expect, type FakeDocument, listing, test, type ViewerApp } from "./app";
import { requestForm } from "./forms";
import { buildPdf, textPdf } from "./pdf";
import { beside, boxOf, divide, expectSides, reading, side } from "./split";
import {
  area,
  chooseAppearance,
  chooseZoom,
  goToPage,
  pageAt,
  pageField,
  readingPoint,
  settle,
} from "./view";

const minuta = { name: "minuta.pdf", bytes: textPdf("Minuta", 9) };
const parecer = { name: "parecer.pdf", bytes: textPdf("Parecer", 6) };
const nota = { name: "nota.pdf", bytes: textPdf("Nota", 3) };
/** O `parecer.pdf` fica à frente: é o último. */
const documents = [minuta, parecer];

const shell = (app: ViewerApp) => app.page.locator(".shell");
const unsaved = (app: ViewerApp) => app.page.getByRole("dialog", { name: "Salvar as alterações?" });
/** O campo "nome" da primeira página de `name`. */
const field = (app: ViewerApp, name: string) =>
  side(app, name).locator('.annotationLayer input[name="nome"]').first();

/** Com o `name` ao lado do que está em uso, pelo menu da aba. */
async function openBeside(app: ViewerApp, name: string): Promise<void> {
  await app.tab(name).click({ button: "right" });
  await app.page.getByRole("menuitem", { name: "Abrir ao lado" }).click();
  await expect(beside(app).locator(".page canvas").first()).toBeVisible();
}

const fill = { width: 1360, height: 900 };

test("a tela cheia mostra só o documento em uso, e na volta os dois estão no lugar", async ({
  app,
}) => {
  await app.launch({ documents });
  await divide(app);
  await goToPage(app, 4);
  const other = await readingPoint(app, reading(app, "minuta.pdf"));
  await app.page.keyboard.press("F11");
  await expect(shell(app)).toHaveClass(/immersive/);
  await expect.poll(() => boxOf(area(app))).toMatchObject({ x: 0, y: 0, ...fill });
  await expect(app.page.locator(".viewer-container:visible")).toHaveCount(1);
  await expect(app.page.locator(".split-head, .split-divider")).toHaveCount(0);
  await expect(app.page.locator(".tab.active .tab-name")).toHaveText("parecer.pdf");

  await app.page.keyboard.press("Escape");
  await expect(shell(app)).not.toHaveClass(/immersive/);
  await expectSides(app, "parecer.pdf", "minuta.pdf");
  await expect(pageField(app)).toHaveValue("4");
  await settle(app, reading(app, "minuta.pdf"));
  expect(await readingPoint(app, reading(app, "minuta.pdf"))).toEqual(other);

  // Dividir com a tela cheia é pedir para ver os dois.
  await app.page.keyboard.press("F11");
  await expect(shell(app)).toHaveClass(/immersive/);
  await app.page.keyboard.press("Control+Shift+d");
  await expect(shell(app)).not.toHaveClass(/immersive/);
  await expectSides(app, "parecer.pdf", "minuta.pdf");
});

test("a apresentação é do documento em uso, e a divisão volta depois dela", async ({ app }) => {
  await app.launch({ documents });
  await divide(app);
  await beside(app).locator(".split-name").click();
  await goToPage(app, 2);
  await app.page.keyboard.press("Control+l");
  await expect(shell(app)).toHaveClass(/presenting/);
  await expect(app.page.locator(".viewer-container:visible")).toHaveCount(1);
  await expect.poll(async () => (await boxOf(pageAt(app, 2))).height).toBeGreaterThan(810);
  await app.page.keyboard.press("ArrowRight");
  await app.page.keyboard.press("Escape");
  await expect(shell(app)).not.toHaveClass(/presenting|immersive/);
  await expectSides(app, "minuta.pdf", "parecer.pdf");
  await expect(pageField(app)).toHaveValue("3");
});

test("o documento do lado nunca é descarregado, por mais abas que se vejam", async ({ app }) => {
  const others = Array.from({ length: MAX_LOADED + 1 }, (_, index) => ({
    name: `outro-${index + 1}.pdf`,
    bytes: textPdf(`Outro ${index + 1}`, 2),
  }));
  await app.launch({ documents: [minuta, ...others, parecer] });
  await openBeside(app, "minuta.pdf");
  await app.page.mouse.move(1000, 500);
  await app.page.mouse.wheel(0, 2000);
  await settle(app, reading(app, "minuta.pdf"));
  const before = await readingPoint(app, reading(app, "minuta.pdf"));
  for (const { name } of others) {
    await app.tab(name).click();
    await app.waitForPage();
  }
  await expect.poll(() => app.page.workers().length).toBe(MAX_LOADED);
  const reads = (await app.calls("document_bytes")).filter(({ args }) => args.documentId === 1);
  expect(reads, "lido uma vez só").toHaveLength(1);
  expect(await readingPoint(app, reading(app, "minuta.pdf"))).toEqual(before);
  await expect(beside(app).locator(".page canvas").first()).toBeVisible();
});

test("o arquivo que muda no disco se atualiza nos dois lados, sem trocar quem está em uso", async ({
  app,
}) => {
  await app.launch({ documents });
  await divide(app);
  await goToPage(app, 3);
  await app.writeFile("minuta.pdf", textPdf("Minuta nova", 9));
  await app.writeFile("parecer.pdf", textPdf("Parecer novo", 6));
  await app.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(side(app, "minuta.pdf").getByText("Minuta nova, página 1")).toBeVisible();
  await expect(side(app, "parecer.pdf").getByText("Parecer novo, página 3")).toBeVisible();
  await expectSides(app, "parecer.pdf", "minuta.pdf");
  await expect(area(app)).toBeFocused();
  const [left, right] = [
    await boxOf(side(app, "parecer.pdf")),
    await boxOf(side(app, "minuta.pdf")),
  ];
  expect(left.x, "cada um continua no lado dele").toBeLessThan(right.x);
  await expect(app.page.locator(".toast-info:not(.leaving)")).toContainText([
    /minuta\.pdf mudou no disco|parecer\.pdf mudou no disco/,
    /minuta\.pdf mudou no disco|parecer\.pdf mudou no disco/,
  ]);
});

test("os que rolam juntos continuam juntos depois de um deles se atualizar", async ({ app }) => {
  await app.launch({ documents });
  await divide(app);
  await app.page.keyboard.press("Control+Shift+l");
  await app.writeFile("minuta.pdf", textPdf("Minuta nova", 9));
  await app.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(side(app, "minuta.pdf").getByText("Minuta nova, página 1")).toBeVisible();
  await expect(app.page.getByRole("button", { name: "Rolar juntos" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await goToPage(app, 4);
  await expect(side(app, "minuta.pdf").getByText("Minuta nova, página 4")).toBeInViewport();
});

test("a faixa do documento assinado e o convite dos anexos são do lado de cada um", async ({
  app,
}) => {
  const signed: FakeDocument = {
    ...minuta,
    listing: listing({ attachments: [attachment()] }),
    signatures: [
      {
        kind: "signature",
        signer: "Ana Lima",
        signedAt: null,
        reason: null,
        location: null,
        coverage: "whole_document",
      },
    ],
  };
  await app.launch({ documents: [signed, parecer] });
  await divide(app);
  const notice = beside(app).getByRole("region", { name: "Assinaturas do documento" });
  await expect(notice).toBeVisible();
  await expect(app.workspace.locator(".notice")).toHaveCount(0);
  const own = await boxOf(side(app, "minuta.pdf"));
  const band = await boxOf(notice);
  expect(band.x).toBeGreaterThanOrEqual(own.x);
  expect(band.x + band.width).toBeLessThanOrEqual(own.x + own.width);

  await app.page.locator(".toast").getByRole("button", { name: "Ver anexos" }).click();
  await expectSides(app, "minuta.pdf", "parecer.pdf");
  await expect(app.workspace.getByRole("button", { name: "nota.xml", exact: true })).toBeVisible();
  await expect(beside(app).locator(".drawer")).toBeHidden();
});

test("cada lado tem a barra lateral dele, com as páginas dele", async ({ app }) => {
  await app.launch({ documents });
  await divide(app);
  await app.page.keyboard.press("F4");
  await expect(side(app, "parecer.pdf").locator(".sidebar-root")).toBeVisible();
  await expect(side(app, "minuta.pdf").locator(".sidebar-root")).toBeHidden();
  await beside(app).locator(".split-name").click();
  await app.page.keyboard.press("F4");
  await expect(side(app, "parecer.pdf").locator(".sidebar-root")).toBeVisible();
  await expect(side(app, "minuta.pdf").locator(".sidebar-root")).toBeVisible();
  await side(app, "minuta.pdf").locator(".thumb").nth(2).click();
  await expect(pageField(app)).toHaveValue("3");
  expect((await readingPoint(app, reading(app, "parecer.pdf"))).page).toBe(1);
});

test("o documento que não abre diz isso no lado dele, e o outro segue como estava", async ({
  app,
}) => {
  const broken = { name: "quebrado.pdf", bytes: Buffer.from("isto não é um PDF") };
  await app.launch({ documents: [broken, parecer] });
  await goToPage(app, 3);
  await app.page.keyboard.press("Control+Shift+d");
  const message = side(app, "quebrado.pdf").locator(".load-error");
  await expect(message).toBeVisible();
  await expectSides(app, "parecer.pdf", "quebrado.pdf");
  await expect(pageField(app)).toHaveValue("3");
  await message.click({ position: { x: 5, y: 5 } });
  await app.page.keyboard.press("F4");
  await app.page.waitForTimeout(400);
  const panel = await boxOf(side(app, "quebrado.pdf").locator(".sidebar-slot"));
  expect(panel.width, "sem páginas, não há barra lateral por cima da mensagem").toBe(0);
});

test("com a barra lateral aberta, as ferramentas de anotação continuam à mão", async ({ app }) => {
  await app.launch({ documents });
  await divide(app);
  await app.page.keyboard.press("F4");
  await app.page.keyboard.press("Control+e");
  await pickTool(app, "Texto");
  const tools = await boxOf(bar(app));
  const panel = await boxOf(app.workspace.locator(".sidebar-root"));
  expect(panel.y).toBeGreaterThanOrEqual(tools.y + tools.height);
  expect(panel.height).toBeGreaterThan(500);
});

test("a anotação e o “Salvar” são do documento em uso", async ({ app }) => {
  await app.launch({ documents });
  await divide(app);
  await selectLine(app, "Parecer, página 1");
  await app.page.keyboard.press("Control+h");
  await expect(editors(app, "highlight")).toHaveCount(1);
  await expect(unsavedMark(app, "parecer.pdf")).toBeVisible();

  await side(app, "minuta.pdf").getByText("Minuta, página 1").click();
  await expectSides(app, "minuta.pdf", "parecer.pdf");
  await selectLine(app, "Minuta, página 1");
  await app.page.keyboard.press("Control+h");
  await expect(editors(app, "highlight")).toHaveCount(1);
  await expect(beside(app).locator(".highlightEditor")).toHaveCount(1);
  expect(await annotationsIn(await save(app))).toHaveLength(1);
  const [saved] = await app.calls("save_document");
  expect(saved?.headers).toEqual({ "document-id": "1" });
  await expect(unsavedMark(app, "minuta.pdf")).toHaveCount(0);
  await expect(unsavedMark(app, "parecer.pdf"), "o outro continua por salvar").toBeVisible();
});

test("quem passa ao outro lado no meio de um texto não perde o texto nem o foco", async ({
  app,
}) => {
  await app.launch({ documents });
  await divide(app);
  await app.page.keyboard.press("Control+e");
  await pickTool(app, "Texto");
  await pageAt(app, 1).click({ position: { x: 300, y: 300 } });
  await expect(editors(app, "freeText")).toHaveCount(1);
  await app.page.keyboard.type("Conferir prazo");
  await side(app, "minuta.pdf").getByText("Minuta, página 1").click();
  await expectSides(app, "minuta.pdf", "parecer.pdf");
  await app.page.waitForTimeout(200);
  await expectSides(app, "minuta.pdf", "parecer.pdf");
  await expect(app.workspace.locator(".textLayer:focus"), "onde se clicou").toHaveCount(1);
  await expect(beside(app).locator(".freeTextEditor")).toContainText("Conferir prazo");
  await expect(unsavedMark(app, "parecer.pdf")).toBeVisible();

  await beside(app).locator(".split-name").click();
  await expectSides(app, "parecer.pdf", "minuta.pdf");
  await expect(bar(app), "a anotação continua de onde estava").toBeVisible();
});

test("dois formulários do mesmo modelo se preenchem cada um com o seu", async ({ app }) => {
  await app.launch({
    documents: [
      { name: "um.pdf", bytes: requestForm() },
      { name: "dois.pdf", bytes: requestForm() },
    ],
  });
  await divide(app);
  await field(app, "dois.pdf").fill("Ana");
  await field(app, "um.pdf").click();
  await expectSides(app, "um.pdf", "dois.pdf");
  await expect(field(app, "um.pdf"), "o clique já põe o cursor no campo").toBeFocused();
  await app.page.keyboard.type("Bruno");
  await expect(field(app, "um.pdf")).toHaveValue("Bruno");
  await expect(field(app, "dois.pdf")).toHaveValue("Ana");
});

test("fechar o app pergunta pelos dois", async ({ app }) => {
  await app.launch({
    documents: [
      { name: "um.pdf", bytes: requestForm() },
      { name: "dois.pdf", bytes: requestForm() },
    ],
  });
  await divide(app);
  await field(app, "dois.pdf").fill("Ana");
  await field(app, "um.pdf").fill("Bruno");
  await expect(unsavedMark(app, "um.pdf")).toBeVisible();
  await app.page.evaluate(() => window.emitFromRust("close-requested", null));
  await expect(unsaved(app).getByText("um.pdf")).toBeVisible();
  await unsaved(app).getByRole("button", { name: "Não salvar" }).click();
  await expect(unsaved(app).getByText("dois.pdf")).toBeVisible();
  await expectSides(app, "dois.pdf", "um.pdf");
  await unsaved(app).getByRole("button", { name: "Não salvar" }).click();
  await expect.poll(async () => (await app.calls("close_window")).length).toBe(1);
});

test("fechar uma aba de fora com alteração por salvar pergunta, e os dois voltam à tela", async ({
  app,
}) => {
  await app.launch({ documents: [minuta, { name: "ficha.pdf", bytes: requestForm() }, parecer] });
  await app.tab("ficha.pdf").click();
  await app.waitForPage();
  await app.workspace.locator('.annotationLayer input[name="nome"]').first().fill("Ana");
  await app.tab("parecer.pdf").click();
  await openBeside(app, "minuta.pdf");
  await app.tab("ficha.pdf").click({ button: "middle" });
  await expect(unsaved(app).getByText("ficha.pdf")).toBeVisible();
  await expect(app.page.locator(".tab.active .tab-name"), "a pergunta é do que se vê").toHaveText(
    "ficha.pdf",
  );
  await unsaved(app).getByRole("button", { name: "Não salvar" }).click();
  await expect(app.page.locator(".tab")).toHaveCount(2);
  await expectSides(app, "parecer.pdf", "minuta.pdf");
});

test("“Fechar as outras” deixa a escolhida sozinha na tela", async ({ app }) => {
  await app.launch({ documents: [nota, ...documents] });
  await openBeside(app, "minuta.pdf");
  await app.tab("nota.pdf").click({ button: "right" });
  await app.page.getByRole("menuitem", { name: "Fechar as outras" }).click();
  await expect(app.page.locator(".tab .tab-name")).toHaveText(["nota.pdf"]);
  await expect(app.page.locator(".stage")).not.toHaveClass(/divided/);
  await app.waitForPage();
  expect((await boxOf(app.workspace)).width).toBe(1360);
});

test("a leitura noturna é de um lado só", async ({ app }) => {
  await app.launch({ documents });
  await divide(app);
  await chooseAppearance(app, "Leitura noturna");
  const filterOf = (name: string) =>
    side(app, name).evaluate((root) => root.classList.contains("night"));
  await expect.poll(() => filterOf("parecer.pdf")).toBe(true);
  expect(await filterOf("minuta.pdf")).toBe(false);
});

test("dois documentos com senha pedem cada um a sua", async ({ app }) => {
  const locked = (name: string, password: string, title: string): FakeDocument => ({
    name,
    bytes: buildPdf({ pages: [{ lines: [title] }], password, encrypted: true }),
  });
  await app.launch({
    documents: [
      locked("um.pdf", "alfa", "Texto um"),
      locked("dois.pdf", "beta", "Texto dois"),
      parecer,
    ],
  });
  const dialog = app.page.getByRole("dialog");
  await openBesideLocked(app, "um.pdf");
  await expect(dialog).toContainText("um.pdf");
  await dialog.getByRole("textbox").fill("alfa");
  await app.page.keyboard.press("Enter");
  await expect(side(app, "um.pdf").getByText("Texto um")).toBeVisible();
  await app.tab("dois.pdf").click();
  await expect(dialog).toContainText("dois.pdf");
  await dialog.getByRole("textbox").fill("beta");
  await app.page.keyboard.press("Enter");
  await expect(side(app, "dois.pdf").getByText("Texto dois")).toBeVisible();
  await expectSides(app, "dois.pdf", "um.pdf");
});

async function openBesideLocked(app: ViewerApp, name: string): Promise<void> {
  await app.tab(name).click({ button: "right" });
  await app.page.getByRole("menuitem", { name: "Abrir ao lado" }).click();
}

test("o que a tela dividida guarda da leitura é o que havia antes dela", async ({ app }) => {
  await app.launch({ documents });
  await chooseZoom(app, "150%");
  await divide(app);
  await goToPage(app, 5);
  await expect
    .poll(async () => (await app.calls("remember_view")).at(-1)?.args.view)
    .toMatchObject({ page: 5, zoom: "1.5" });
});
