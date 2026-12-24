// A aba fechada que volta, e os recentes com um documento aberto.

import { expect, test, type ViewerApp } from "./app";
import { textPdf } from "./pdf";
import { goToPage, pageField, readingPoint, settle } from "./view";

const doc = (name: string) => ({ name, bytes: textPdf(name, 5) });
const tabNames = (app: ViewerApp) => app.page.locator(".tab .tab-name");
const active = (app: ViewerApp) => app.page.locator(".tab.active .tab-name");
const recentButton = (app: ViewerApp) => app.page.getByRole("button", { name: "Recentes" });
const reopen = (app: ViewerApp) => app.page.keyboard.press("Control+Shift+T");

test("a aba fechada volta ao lugar dela, na página e no ponto em que estava", async ({ app }) => {
  await app.launch({ documents: [doc("a.pdf"), doc("b.pdf"), doc("c.pdf")] });
  await app.tab("b.pdf").click();
  await app.waitForPage();
  await goToPage(app, 3);
  await app.page.mouse.move(600, 500);
  await app.page.mouse.wheel(0, 120);
  await settle(app);
  const before = await readingPoint(app);
  expect(before.page).toBe(3);

  // Sem esperar a leitura ser guardada, que é a pressa de quem fechou sem querer.
  await app.page.keyboard.press("Control+w");
  await reopen(app);
  await expect(tabNames(app)).toHaveText(["a.pdf", "b.pdf", "c.pdf"]);
  await expect(active(app)).toHaveText("b.pdf");
  await app.waitForPage();
  await expect(pageField(app)).toHaveValue("3");
  await settle(app);
  const after = await readingPoint(app);
  expect(after.page).toBe(before.page);
  expect(after.down).toBeCloseTo(before.down, 1);
  await expect(
    app.page.locator(".toast"),
    "quem reabriu sabe onde estava: não há o que avisar",
  ).toHaveCount(0);
});

test("fechadas em seguida, as abas voltam da última para a primeira", async ({ app }) => {
  await app.launch({ documents: [doc("a.pdf"), doc("b.pdf"), doc("c.pdf")] });
  for (const left of [2, 1, 0]) {
    await app.page.keyboard.press("Control+w");
    await expect(app.page.locator(".tab")).toHaveCount(left);
  }
  await expect(app.page.locator(".welcome")).toBeVisible();
  for (let times = 0; times < 3; times += 1) await reopen(app);
  await expect(tabNames(app)).toHaveText(["a.pdf", "b.pdf", "c.pdf"]);
  await expect(active(app), "a que voltou por último").toHaveText("c.pdf");

  await reopen(app);
  await expect(app.page.locator(".toast")).toHaveText(/Não há aba fechada para reabrir/);
});

test("o menu da aba também reabre a que foi fechada", async ({ app }) => {
  await app.launch({ documents: [doc("a.pdf"), doc("b.pdf")] });
  await app.page.keyboard.press("Control+w");
  await app.tab("a.pdf").click({ button: "right" });
  await app.page.getByRole("menuitem", { name: /Reabrir aba fechada/ }).click();
  await expect(tabNames(app)).toHaveText(["a.pdf", "b.pdf"]);
});

test("apagar o histórico leva junto as abas fechadas", async ({ app }) => {
  await app.launch({ documents: [doc("a.pdf"), doc("b.pdf")] });
  await app.page.keyboard.press("Control+w");
  await expect(app.page.locator(".tab")).toHaveCount(1);
  await app.page.keyboard.press("Control+,");
  await app.page.getByRole("button", { name: "Apagar o histórico de leitura" }).click();
  await app.page.keyboard.press("Escape");
  await reopen(app);
  await expect(app.page.locator(".toast-info")).toHaveText(/Não há aba fechada/);
  await expect(app.page.locator(".tab")).toHaveCount(1);
});

test("a aba cujo arquivo sumiu diz por que não volta", async ({ app }) => {
  await app.launch({
    documents: [doc("a.pdf")],
    responses: {
      reopen_closed_tab: {
        state: "failed",
        name: "b.pdf",
        error: { code: "file_not_found", message: "simulated failure" },
      },
    },
  });
  await reopen(app);
  await expect(app.page.locator(".toast-error")).toContainText("b.pdf: ");
});

test("os recentes estão à mão com um documento aberto", async ({ app }) => {
  await app.launch({
    documents: [doc("a.pdf"), { ...doc("ata.pdf"), later: true }],
    recent: [
      { name: "ata.pdf", folder: "C:\\Reunioes\\Maio" },
      { name: "ata.pdf", folder: "C:\\Reunioes\\Junho", state: "missing" },
    ],
  });
  await recentButton(app).focus();
  await app.page.keyboard.press("Enter");
  const items = app.page.getByRole("menu").getByRole("menuitem");
  await expect(items, "a pasta separa os que têm o mesmo nome").toHaveText([
    /ata\.pdf.*Maio/,
    /ata\.pdf.*Junho/,
    /Reabrir aba fechada/,
  ]);
  await expect(items.first()).toHaveAttribute("title", "C:\\Reunioes\\Maio\\ata.pdf");
  await items.first().click();
  await expect(tabNames(app)).toHaveText(["a.pdf", "ata.pdf"]);
  await expect(active(app)).toHaveText("ata.pdf");

  await recentButton(app).click();
  await items.nth(1).click();
  await app.page.locator(".toast-error").getByRole("button", { name: "Tirar da lista" }).click();
  expect(await app.calls("remove_recent")).toHaveLength(1);
});

test("sem recentes, o menu diz por quê", async ({ app }) => {
  await app.launch({ documents: [doc("a.pdf")] });
  await recentButton(app).click();
  await expect(app.page.getByRole("menuitem", { name: /Nenhum outro documento/ })).toBeDisabled();
  await app.page.keyboard.press("Escape");
  await app.page.keyboard.press("Control+,");
  await app.page.getByLabel("Lembrar os documentos abertos").uncheck();
  await app.page.keyboard.press("Escape");
  await recentButton(app).click();
  await expect(app.page.getByRole("menuitem", { name: /estão desligados/ })).toBeDisabled();
});
