// O arquivo aberto que outro programa muda: a aba se recarrega sozinha quando não custa nada à
// pessoa, e pergunta quando custa.

import { drag, editors, pickTool } from "./annotating";
import { expect, test, type ViewerApp } from "./app";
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

const first = textPdf("Primeira", 6);
const second = textPdf("Segunda", 6);
const text = (app: ViewerApp, words: string) => app.workspace.getByText(words, { exact: true });
const notice = (app: ViewerApp) => app.workspace.getByRole("region", { name: "Arquivo alterado" });
const infoToast = (app: ViewerApp) => app.page.locator(".toast-info:not(.leaving)");
const ids = async (app: ViewerApp, command: string) =>
  (await app.calls(command)).map(({ args }) => args.documentId);

/** A pessoa volta ao app, que é quando ele confere o arquivo. */
const comeBack = (app: ViewerApp) =>
  app.page.evaluate(() => window.dispatchEvent(new Event("focus")));

async function change(app: ViewerApp, name: string, bytes: Buffer | null): Promise<void> {
  await app.writeFile(name, bytes);
  await comeBack(app);
}

test("a versão nova aparece sozinha, no mesmo ponto, com o mesmo zoom e no mesmo lugar", async ({
  app,
}) => {
  await app.launch({
    documents: [
      { name: "a.pdf", bytes: first },
      { name: "b.pdf", bytes: first },
      { name: "c.pdf", bytes: first },
    ],
  });
  await app.tab("b.pdf").click();
  await app.waitForPage();
  await chooseZoom(app, "150%");
  await goToPage(app, 4);
  await app.page.mouse.move(600, 500);
  await app.page.mouse.wheel(0, 200);
  await settle(app);
  const before = await readingPoint(app);

  await change(app, "b.pdf", second);
  await expect(text(app, "Segunda, página 4")).toBeVisible();
  await expect(infoToast(app)).toContainText("b.pdf mudou no disco e foi atualizado aqui");
  await expect(app.page.locator(".tab .tab-name")).toHaveText(["a.pdf", "b.pdf", "c.pdf"]);
  await expect(app.page.locator(".tab.active .tab-name")).toHaveText("b.pdf");
  await expect(zoomField(app)).toHaveValue("150%");
  await settle(app);
  const after = await readingPoint(app);
  expect(after.page).toBe(before.page);
  expect(after.down).toBeCloseTo(before.down, 1);

  await expect.poll(() => ids(app, "close_document"), "o documento antigo é liberado").toEqual([2]);
  expect((await app.calls("close_document")).at(0)?.args.tab, "a aba não foi fechada").toBeNull();
  await app.page.keyboard.press("Control+Shift+T");
  await expect(infoToast(app).last()).toContainText("Não há aba fechada");
});

test("a mudança que ainda não parou espera", async ({ app }) => {
  await app.launch({ documents: [{ name: "a.pdf", bytes: first }] });
  await change(app, "a.pdf", Buffer.from("%PDF-1.7 pela metade"));
  await expect.poll(async () => (await app.calls("file_on_disk")).length).toBeGreaterThan(0);
  await app.writeFile("a.pdf", second);
  await expect(text(app, "Segunda, página 1")).toBeVisible();
  expect(await app.calls("reload_document"), "só a versão pronta foi aberta").toHaveLength(1);
});

test("a versão nova que não abre não tira a antiga da tela", async ({ app }) => {
  await app.launch({ documents: [{ name: "a.pdf", bytes: first }] });
  await change(app, "a.pdf", Buffer.from("%PDF-1.7 pela metade"));
  await expect(app.page.locator(".toast-warning")).toContainText("a versão nova não abriu");
  await expect(text(app, "Primeira, página 1")).toBeVisible();
  await expect(app.page.locator(".workspace")).toHaveCount(1);

  // O outro programa terminou: a próxima mudança conta de novo.
  await change(app, "a.pdf", second);
  await expect(text(app, "Segunda, página 1")).toBeVisible();
});

test("o arquivo que sumiu com a unidade não atrapalha a leitura", async ({ app }) => {
  await app.launch({ documents: [{ name: "a.pdf", bytes: first }] });
  await change(app, "a.pdf", null);
  await expect.poll(async () => (await app.calls("file_on_disk")).length).toBeGreaterThan(0);
  await expect(text(app, "Primeira, página 1")).toBeVisible();
  await expect(app.page.locator(".toast")).toHaveCount(0);
  await expect(notice(app)).toHaveCount(0);

  await app.page.keyboard.press("F5");
  await expect(app.page.locator(".toast-error"), "a quem pediu, o motivo é dito").toContainText(
    "a.pdf: ",
  );
  await expect(text(app, "Primeira, página 1")).toBeVisible();
});

test("só o arquivo da aba à vista é conferido, e os outros ao chegar a vez", async ({ app }) => {
  await app.launch({
    documents: [
      { name: "a.pdf", bytes: first },
      { name: "b.pdf", bytes: first },
    ],
  });
  await app.writeFile("a.pdf", second);
  await comeBack(app);
  await expect.poll(() => ids(app, "file_on_disk")).toContain(2);
  expect(await ids(app, "file_on_disk")).not.toContain(1);
  await app.tab("a.pdf").click();
  await expect(text(app, "Segunda, página 1")).toBeVisible();
});

test.describe("com alteração por salvar", () => {
  const form = requestForm({ nome: "Ana" });
  const newer = requestForm({ nome: "Bia" });
  const name = (app: ViewerApp) => pageAt(app, 1).locator('[name="nome"]');

  async function fill(app: ViewerApp): Promise<void> {
    await app.launch({ documents: [{ name: "a.pdf", bytes: form }] });
    await name(app).fill("Caio");
    await change(app, "a.pdf", newer);
    await expect(notice(app)).toContainText("mudou no disco");
  }

  test("a aba não se recarrega sozinha, e a pessoa pode ficar como está", async ({ app }) => {
    await fill(app);
    await expect(name(app)).toHaveValue("Caio");
    await expect(name(app), "o aviso não tira ninguém do campo").toBeFocused();
    await notice(app).getByRole("button", { name: "Continuar com esta versão" }).press("Enter");
    await expect(notice(app)).toHaveCount(0);
    await expect(app.workspace.locator(".viewer-container")).toBeFocused();
    await comeBack(app);
    await app.page.waitForTimeout(1_500);
    await expect(notice(app), "a mesma mudança não é avisada duas vezes").toHaveCount(0);
    expect(await app.calls("reload_document")).toHaveLength(0);
  });

  test("cancelar a pergunta não perde nada; descartar mostra a versão nova", async ({ app }) => {
    await fill(app);
    const question = app.page.getByRole("dialog", { name: "Recarregar o documento?" });
    await notice(app).getByRole("button", { name: "Recarregar" }).click();
    await question.getByRole("button", { name: "Cancelar" }).click();
    await expect(name(app)).toHaveValue("Caio");

    await app.page.keyboard.press("F5");
    await question.getByRole("button", { name: "Recarregar sem salvar" }).click();
    await expect(name(app)).toHaveValue("Bia");
    await expect(notice(app)).toHaveCount(0);
  });

  test("salvar cópia leva as alterações, e só depois recarrega", async ({ app }) => {
    await fill(app);
    await app.page.keyboard.press("F5");
    await app.page.getByRole("button", { name: "Salvar cópia…" }).click();
    await expect(name(app)).toHaveValue("Bia");
    expect(await app.calls("save_edited_copy")).toHaveLength(1);
  });
});

test("quem está com texto selecionado é avisado, e não interrompido", async ({ app }) => {
  await app.launch({ documents: [{ name: "a.pdf", bytes: first }] });
  await text(app, "Primeira, página 1").dblclick();
  await change(app, "a.pdf", second);
  await expect(notice(app)).toBeVisible();
  await expect(text(app, "Primeira, página 1")).toBeVisible();
  await notice(app).getByRole("button", { name: "Recarregar" }).click();
  await expect(text(app, "Segunda, página 1")).toBeVisible();
});

test("quem está anotando é avisado, e o desenho a meio não se perde", async ({ app }) => {
  await app.launch({ documents: [{ name: "a.pdf", bytes: first }] });
  await app.page.keyboard.press("Control+e");
  await pickTool(app, "Desenhar");
  await change(app, "a.pdf", second);
  await expect(notice(app)).toBeVisible();
  await expect(text(app, "Primeira, página 1")).toBeVisible();

  await drag(app, 1, [200, 300], [320, 340]);
  await notice(app).getByRole("button", { name: "Recarregar" }).click();
  const dialog = app.page.getByRole("dialog", { name: "Recarregar o documento?" });
  await expect(dialog).toContainText("ainda não foi salvo");
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await expect(editors(app, "ink")).toHaveCount(1);
  expect(await app.calls("reload_document")).toHaveLength(0);
});

test("a mão ligada continua ligada na versão nova", async ({ app }) => {
  await app.launch({ documents: [{ name: "a.pdf", bytes: first }] });
  await app.page.keyboard.press("h");
  await change(app, "a.pdf", second);
  await expect(text(app, "Segunda, página 1")).toBeVisible();
  await expect(area(app)).toHaveClass(/hand/);
  await expect(app.page.getByRole("button", { name: "Mão", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("a tela cheia passa à versão nova, sem abrir os painéis", async ({ app }) => {
  await app.launch({ documents: [{ name: "a.pdf", bytes: first }] });
  await app.page.keyboard.press("F11");
  await expect(app.workspace).not.toHaveClass(/sidebar-open/);
  await change(app, "a.pdf", second);
  await expect(text(app, "Segunda, página 1")).toBeVisible();
  await expect(app.workspace).not.toHaveClass(/sidebar-open/);
  await app.page.keyboard.press("F11");
  await expect(app.workspace, "de volta à janela, o painel também volta").toHaveClass(
    /sidebar-open/,
  );
});

test("a tela cheia pedida enquanto a versão nova se abre também vale para ela", async ({ app }) => {
  await app.launch({
    documents: [{ name: "a.pdf", bytes: first }],
    delays: { document_bytes: 1_000 },
  });
  await change(app, "a.pdf", second);
  await expect.poll(async () => (await app.calls("document_bytes")).length).toBe(2);
  await app.page.keyboard.press("F11");
  await expect(text(app, "Primeira, página 1"), "a versão nova ainda não chegou").toBeVisible();
  await expect(text(app, "Segunda, página 1")).toBeVisible();
  await expect(app.workspace).not.toHaveClass(/sidebar-open/);
});

test("quem apresenta não vê a tela mudar: o aviso espera na aba", async ({ app }) => {
  await app.launch({ documents: [{ name: "a.pdf", bytes: first }] });
  await app.page.keyboard.press("Control+l");
  await expect(app.page.locator(".shell")).toHaveClass(/presenting/);
  await change(app, "a.pdf", second);
  const waiting = app.workspace.locator("[aria-label='Arquivo alterado']");
  await expect(waiting).toHaveCount(1);
  await expect(waiting, "por cima da página apresentada não há aviso").toBeHidden();
  await expect(text(app, "Primeira, página 1")).toBeVisible();
  await app.page.keyboard.press("Escape");
  await notice(app).getByRole("button", { name: "Recarregar" }).click();
  await expect(text(app, "Segunda, página 1")).toBeVisible();
});

test("os marcadores da pessoa ficam na versão nova, guardados ou não", async ({ app }) => {
  const settings = { privacy: { rememberDocuments: false } };
  await app.launch({ documents: [{ name: "a.pdf", bytes: first }], settings });
  await goToPage(app, 4);
  await app.page.keyboard.press("Control+b");
  await expect(app.page.locator(".toast-success")).toContainText("Página 4 marcada");
  await change(app, "a.pdf", second);
  await expect(text(app, "Segunda, página 4")).toBeVisible();
  await app.workspace.getByRole("tab", { name: "Sumário" }).click();
  await expect(app.workspace.locator(".bookmark-row")).toHaveText(["Página 44"]);
});

test("o F5 mostra a versão nova sem esperar, ou diz que não há nenhuma", async ({ app }) => {
  await app.launch({ documents: [{ name: "a.pdf", bytes: first }] });
  await goToPage(app, 3);
  await app.page.keyboard.press("F5");
  await expect(infoToast(app)).toContainText("a.pdf não mudou no disco");
  expect(await app.calls("document_bytes")).toHaveLength(1);

  await app.writeFile("a.pdf", second);
  await app.page.keyboard.press("F5");
  await expect(text(app, "Segunda, página 3")).toBeVisible();
  await expect(pageField(app)).toHaveValue("3");
});

test("o arquivo aberto de novo depois de mudar toma o lugar da aba dele", async ({ app }) => {
  await app.launch({
    documents: [
      { name: "a.pdf", bytes: first },
      { name: "b.pdf", bytes: first },
      { name: "a.pdf", bytes: second, later: true },
    ],
  });
  await app.emit("documents-opened", {
    opened: [
      { id: 3, name: "a.pdf", size: 9, path: "C:\\Documentos\\a.pdf", parentId: null, view: null },
    ],
    failed: [],
    background: false,
  });
  await expect(text(app, "Segunda, página 1")).toBeVisible();
  await expect(app.page.locator(".tab .tab-name")).toHaveText(["a.pdf", "b.pdf"]);
});
