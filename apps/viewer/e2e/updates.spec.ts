// A atualização do app: só existe quando o Rust diz, avisa sem atrapalhar e só instala com o
// sim da pessoa e com tudo salvo.

import type { Page } from "@playwright/test";

import { expect, type FakeDocument, test, type ViewerApp } from "./app";
import { buildPdf, textPdf } from "./pdf";

const update = { version: "0.2.0", notes: ["Novo", "- Impressão mais rápida."] };

const plain: FakeDocument = { name: "contrato.pdf", bytes: textPdf("Contrato", 1) };

const form: FakeDocument = {
  name: "requerimento.pdf",
  bytes: buildPdf({
    pages: [
      {
        lines: ["Requerimento"],
        fields: [{ kind: "text", name: "nome", rect: { x: 60, y: 600, width: 300, height: 24 } }],
      },
    ],
  }),
};

const question = (page: Page) => page.getByRole("dialog", { name: "Atualizar o Violeta PDF?" });
const accept = (page: Page) =>
  question(page).getByRole("button", { name: "Atualizar", exact: true }).click();
const notice = (page: Page) => page.getByText("Saiu a versão 0.2.0 do Violeta PDF.");

async function openSettings({ page }: ViewerApp) {
  await expect(page.getByRole("button", { name: "Configurações e ajuda" })).toBeVisible();
  await page.keyboard.press("Control+,");
  return page.getByRole("dialog", { name: "Configurações" });
}

test("o app que não se atualiza não procura nada nem mostra a opção", async ({ app }) => {
  await app.launch({ documents: [plain], responses: { check_update: update } });
  const settings = await openSettings(app);
  await expect(settings.getByRole("heading", { name: "Privacidade" })).toBeVisible();
  await expect(settings.getByRole("heading", { name: "Atualizações" })).toHaveCount(0);
  expect(await app.calls("check_update")).toEqual([]);
});

test("a versão nova é avisada, e só o sim da pessoa a instala", async ({ app }) => {
  await app.launch({ documents: [plain], updates: true, responses: { check_update: update } });
  const { page } = app;
  await expect(notice(page)).toBeVisible();
  expect((await app.calls("check_update")).map(({ args }) => args)).toEqual([{ automatic: true }]);

  await page.getByRole("button", { name: "Ver e atualizar" }).click();
  await expect(question(page)).toContainText("Versão 0.2.0");
  await expect(question(page)).toContainText("- Impressão mais rápida.");
  await expect(question(page)).toContainText("abre de novo com as suas abas.");
  await question(page).getByRole("button", { name: "Cancelar" }).click();
  await expect(question(page)).toBeHidden();
  expect(await app.calls("download_update")).toEqual([]);

  const settings = await openSettings(app);
  await settings.getByRole("button", { name: "Procurar agora" }).click();
  await accept(page);
  await expect.poll(async () => (await app.calls("install_update")).length).toBe(1);
  expect(await app.calls("download_update")).toHaveLength(1);
});

test("antes de instalar, o que está por salvar é perguntado", async ({ app }) => {
  await app.launch({ documents: [form], updates: true, responses: { check_update: update } });
  const { page } = app;
  await app.workspace.locator('[name="nome"]').fill("João Conceição");
  const unsaved = page.getByRole("dialog", { name: "Salvar as alterações?" });

  await page.getByRole("button", { name: "Ver e atualizar" }).click();
  await accept(page);
  await unsaved.getByRole("button", { name: "Cancelar" }).click();
  await expect(unsaved).toBeHidden();
  expect(await app.calls("install_update")).toEqual([]);

  const settings = await openSettings(app);
  await settings.getByRole("button", { name: "Procurar agora" }).click();
  await accept(page);
  await unsaved.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect.poll(async () => (await app.calls("install_update")).length).toBe(1);
  expect(await app.calls("save_document")).toHaveLength(1);
  expect(await app.calls("close_window"), "quem fecha é a instalação").toEqual([]);
});

for (const { what, tabs, says } of [
  {
    what: "as que não voltam são ditas pelo nome",
    tabs: { returning: 1, lost: ["laudo.pdf", "anexo.pdf"] },
    says: "abre de novo com as suas abas, menos estas, que não reabrem: laudo.pdf, anexo.pdf.",
  },
  {
    what: "se nenhuma volta, os documentos fecham e não reabrem",
    tabs: { returning: 0, lost: ["laudo.pdf"] },
    says: "abre de novo, sem os documentos que estão abertos: eles fecham e não reabrem.",
  },
  {
    what: "sem nenhuma aberta, não se fala delas",
    tabs: { returning: 0, lost: [] },
    says: "instala a versão nova e abre de novo.",
  },
]) {
  test(`o que é das abas quem diz é o Rust, na hora da pergunta: ${what}`, async ({ app }) => {
    await app.launch({
      documents: [plain],
      updates: true,
      responses: { check_update: update, tabs_after_update: tabs },
    });
    await expect(notice(app.page)).toBeVisible();
    expect(await app.calls("tabs_after_update"), "a resposta de antes já não valeria").toEqual([]);
    await app.page.getByRole("button", { name: "Ver e atualizar" }).click();
    await expect(question(app.page).getByText(says)).toBeVisible();
  });
}

test("sem saber o que é das abas, não se oferece a atualização", async ({ app }) => {
  await app.launch({
    documents: [plain],
    updates: true,
    failures: { tabs_after_update: "internal" },
    responses: { check_update: update },
  });
  await app.page.getByRole("button", { name: "Ver e atualizar" }).click();
  await expect(app.page.locator(".toast-error")).toBeVisible();
  await expect(question(app.page)).toHaveCount(0);
});

test("a falha só aparece a quem pediu, e o que falha não instala", async ({ app }) => {
  await app.launch({
    documents: [plain],
    updates: true,
    failures: { check_update: "update_check_failed", download_update: "update_download_failed" },
    responses: { check_update: update },
  });
  const { page } = app;
  await expect.poll(async () => (await app.calls("check_update")).length).toBe(1);
  const settings = await openSettings(app);
  await expect(page.locator(".toast")).toHaveCount(0);
  await settings.getByRole("button", { name: "Procurar agora" }).click();
  await expect(page.getByText("Não foi possível procurar a atualização.")).toBeVisible();

  await page.evaluate(() => window.recoverRust("check_update"));
  await settings.getByRole("button", { name: "Procurar agora" }).click();
  await accept(page);
  await expect(page.getByText("não passou na conferência")).toBeVisible();
  expect(await app.calls("install_update")).toEqual([]);
});

test("a procura pode ser desligada, e a tela diz que é a única conversa com a rede", async ({
  app,
}) => {
  await app.launch({ documents: [plain], updates: true });
  const settings = await openSettings(app);
  const section = settings.getByRole("region", { name: "Atualizações" });
  await expect(section).toContainText("É a única vez em que o Violeta usa a internet sozinho");
  await section.getByText("Procurar versões novas").click();
  await expect(section.getByRole("checkbox")).not.toBeChecked();
  await expect
    .poll(async () => (await app.calls("update_settings")).map(({ args }) => args))
    .toEqual([{ changes: { updates: { check: false } } }]);

  await section.getByRole("button", { name: "Procurar agora" }).click();
  await expect(app.page.getByText("já está na versão mais nova")).toBeVisible();
});
