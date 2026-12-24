// A chegada de documentos: pela partida, pelos avisos do Rust, pela recarga e pelos recentes.

import type { Page } from "@playwright/test";

import { expect, test } from "./app";
import { textPdf } from "./pdf";

const doc = (name: string, later = false) => ({ name, bytes: textPdf(name, 2), later });

const tabNames = (page: Page) => page.locator(".tab .tab-name").allTextContents();

const activeTab = (page: Page) => page.locator(".tab.active .tab-name");

test("recarregar a janela devolve as abas, na ordem e com a mesma à frente", async ({ app }) => {
  await app.launch({ documents: [doc("um.pdf"), doc("dois.pdf"), doc("tres.pdf")] });
  await app.tab("dois.pdf").click();
  await expect(activeTab(app.page)).toHaveText("dois.pdf");

  await app.page.reload();
  await app.waitForPage();
  expect(await tabNames(app.page)).toEqual(["um.pdf", "dois.pdf", "tres.pdf"]);
  await expect(activeTab(app.page)).toHaveText("dois.pdf");
  await expect(app.workspace.getByText("dois.pdf, página 1")).toBeVisible();
});

test("o arquivo já aberto traz a aba dele para a frente, sem repetir", async ({ app }) => {
  await app.launch({ documents: [doc("um.pdf"), doc("dois.pdf")] });
  await expect(activeTab(app.page)).toHaveText("dois.pdf");
  await app.deliver("um.pdf");
  await expect(activeTab(app.page)).toHaveText("um.pdf");
  expect(await tabNames(app.page)).toEqual(["um.pdf", "dois.pdf"]);
  expect(await app.calls("document_bytes"), "os bytes não são pedidos de novo").toHaveLength(2);
});

test("vários arquivos ficam na ordem do pedido, e o último pedido vai à frente", async ({
  app,
}) => {
  await app.launch({ documents: [doc("a.pdf", true), doc("b.pdf", true), doc("c.pdf", true)] });
  await app.deliver("c.pdf");
  await app.deliver("a.pdf", { background: true });
  await app.deliver("b.pdf", { background: true });
  await expect(app.page.locator(".tab")).toHaveCount(3);
  expect(await tabNames(app.page)).toEqual(["a.pdf", "b.pdf", "c.pdf"]);
  await expect(activeTab(app.page)).toHaveText("c.pdf");
  await app.waitForPage();
});

test("o arquivo fechado abre de novo se for pedido de novo", async ({ app }) => {
  await app.launch({ documents: [doc("um.pdf"), doc("dois.pdf")] });
  await app.page.keyboard.press("Control+w");
  await expect(app.page.locator(".tab")).toHaveCount(1);
  const closed = async () =>
    (await app.calls("close_document")).map(({ args: { documentId, seen } }) => ({
      documentId,
      seen,
    }));
  expect(await closed()).toEqual([{ documentId: 2, seen: 1 }]);
  await app.deliver("dois.pdf");
  await expect(activeTab(app.page)).toHaveText("dois.pdf");
  await app.waitForPage();
  await app.page.keyboard.press("Control+w");
  await expect(app.page.locator(".tab")).toHaveCount(1);
  expect(await closed(), "a conta das entregas é a que o Rust confere").toEqual([
    { documentId: 2, seen: 1 },
    { documentId: 2, seen: 2 },
  ]);
});

test("o arquivo lento é anunciado, e o rápido não pisca na tela", async ({ app }) => {
  await app.launch();
  const notice = app.page.getByRole("status").locator(".toast-progress");

  await app.emit("documents-opening", ["rapido.pdf"]);
  await app.emit("documents-opening", []);
  await app.page.waitForTimeout(600);
  await expect(notice).toHaveCount(0);

  await app.emit("documents-opening", ["lento.pdf", "outro.pdf"]);
  await expect(notice).toHaveText("Abrindo lento.pdf e mais 1…");
  await app.emit("documents-opening", ["lento.pdf"]);
  await expect(notice).toHaveText("Abrindo lento.pdf…");
  await app.emit("documents-opening", []);
  await expect(notice).toHaveCount(0);
});

test("a falha de abrir diz o arquivo e o que fazer", async ({ app }) => {
  await app.launch();
  await app.emit("documents-opened", {
    opened: [],
    failed: [{ name: "relatorio.pdf", error: { code: "file_in_use", message: "x" } }],
    background: false,
  });
  await expect(app.page.getByText(/relatorio\.pdf: .*Feche-o lá e tente de novo/)).toBeVisible();
});

test("o recente fora do ar fica na lista, com o motivo, até a pessoa tirar", async ({ app }) => {
  await app.launch({
    recent: [
      { name: "ata.pdf", folder: "C:\\Docs" },
      { name: "pendrive.pdf", folder: "E:\\", state: "unreachable" },
      { name: "apagado.pdf", folder: "C:\\Docs", state: "missing" },
    ],
  });
  const row = (name: string) => app.page.locator(".recent-row", { hasText: name });
  await expect(row("pendrive.pdf")).toContainText("a unidade ou a rede está fora do ar");
  await expect(row("apagado.pdf")).toContainText("Não está mais nesta pasta");
  await expect(row("ata.pdf").locator(".recent-state")).toBeEmpty();

  await row("pendrive.pdf")
    .getByRole("button", { name: /pendrive\.pdf/ })
    .click();
  await expect(app.page.getByText(/Conecte o pendrive, a rede ou a VPN/)).toBeVisible();
  await expect(row("pendrive.pdf"), "a falha não tira o item").toBeVisible();

  const remove = row("pendrive.pdf").getByRole("button", { name: "Tirar da lista" });
  await expect(remove).toHaveAccessibleDescription("pendrive.pdf");
  await remove.focus();
  await app.page.keyboard.press("Enter");
  await expect(row("pendrive.pdf")).toHaveCount(0);
  expect(await app.calls("remove_recent")).toEqual([
    { command: "remove_recent", args: { recentId: 2 } },
  ]);
  await expect(
    row("apagado.pdf").getByRole("button", { name: "Tirar da lista" }),
    "o foco passa para o vizinho",
  ).toBeFocused();
});

test("vários arquivos que não abrem viram um aviso só, e a lista diz o motivo de cada um", async ({
  app,
}) => {
  const { page } = app;
  await app.launch({ documents: [{ name: "contrato.pdf", bytes: textPdf("Contrato", 2) }] });
  const names = ["ata.pdf", "lei.pdf", "mapa.pdf", "nota.pdf", "oficio.pdf", "parecer.pdf"];
  for (const name of names) {
    await app.emit("documents-opened", {
      opened: [],
      failed: [{ name, error: { code: "not_a_pdf", message: "diagnostic" } }],
      background: false,
    });
  }
  const notice = page.getByRole("alert").locator(".toast:not(.leaving)");
  await expect(notice).toHaveCount(1);
  await expect(notice).toContainText("6 arquivos não puderam ser abertos.");
  expect((await notice.boundingBox())?.height, "uma linha só").toBeLessThan(60);

  // Do documento, os avisos são a área seguinte.
  await expect(app.workspace.locator(".viewer-container")).toBeFocused();
  await page.keyboard.press("F6");
  await expect(
    notice.getByRole("button", { name: "Ver quais" }),
    "o F6 chega ao aviso",
  ).toBeFocused();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Arquivos que não abriram" });
  await expect(dialog.getByRole("listitem")).toHaveCount(6);
  await expect(dialog.getByRole("listitem").first()).toContainText("O arquivo não é um PDF");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".toast")).toHaveCount(0);
  await expect(app.workspace.locator(".viewer-container")).toBeFocused();
});

test("o aviso do arquivo que sumiu oferece tirá-lo da lista", async ({ app }) => {
  await app.launch({
    recent: [
      { name: "sumiu.pdf", folder: "C:\\Docs", state: "missing" },
      { name: "ata.pdf", folder: "C:\\Docs" },
    ],
  });
  const toast = app.page.locator(".toast:not(.leaving)");
  await app.page.getByRole("button", { name: /sumiu\.pdf/ }).click();
  await toast.getByRole("button", { name: "Tirar da lista" }).click();
  await expect(app.page.locator(".recent-row")).toHaveCount(1);
  await expect(toast).toHaveCount(0);
  await expect(
    app.page.locator(".recent-row").getByRole("button", { name: "Tirar da lista" }),
    "o foco vai para o item que tomou o lugar",
  ).toBeFocused();
});

test("tirar o recente pela lista leva junto o aviso de que ele não abriu", async ({ app }) => {
  await app.launch({ recent: [{ name: "sumiu.pdf", folder: "C:\\Docs", state: "missing" }] });
  await app.page.getByRole("button", { name: /sumiu\.pdf/ }).click();
  await expect(app.page.locator(".toast-error")).toBeVisible();
  await app.page.locator(".recent-row").getByRole("button", { name: "Tirar da lista" }).click();
  await expect(app.page.locator(".toast-error")).toHaveCount(0);
  await expect(app.page.getByRole("button", { name: "Abrir PDF", exact: true })).toBeFocused();
});
