// As preferências: valem desde o primeiro desenho, mudam na hora e vão para o Rust. E as telas
// de atalhos e Sobre, que existem também sem documento aberto.

import type { ViewerApp } from "./app";
import { attachment, expect, listing, test } from "./app";
import { textPdf } from "./pdf";
import { area, chooseAppearance, expectFittedWidth } from "./view";

const documents = [{ name: "contrato.pdf", bytes: textPdf("Contrato", 5) }];

const theme = (app: ViewerApp) => app.page.locator("html").getAttribute("data-theme");

const appMenu = (app: ViewerApp) => app.page.getByRole("button", { name: "Configurações e ajuda" });

/** O zoom marcado no menu da barra. */
async function expectZoom(app: ViewerApp, name: string): Promise<void> {
  await app.page.getByRole("button", { name: "Níveis de zoom" }).click();
  await expect(app.page.getByRole("menuitemradio", { name, checked: true })).toBeVisible();
  await app.page.keyboard.press("Escape");
}

async function openMenuItem(app: ViewerApp, item: string): Promise<void> {
  await appMenu(app).click();
  await app.page.getByRole("menuitem", { name: item }).click();
}

test("o documento abre com o zoom, os modos e o painel das preferências", async ({ app }) => {
  await app.launch({
    documents,
    settings: {
      reading: {
        zoom: "page-width",
        scrollMode: "wrapped",
        spreadMode: "odd",
        sidebar: false,
        nightMode: true,
      },
    },
  });
  await expect(app.workspace).not.toHaveClass(/sidebar-open/);
  await expect(app.workspace).toHaveClass(/night/);
  await expect(app.workspace.locator(".pdfViewer")).toHaveClass(/scrollWrapped/);
  await expect(app.workspace.locator(".spread").first().locator(".page")).toHaveCount(2);
  await expectZoom(app, "Ajustar à largura");
});

test("sem preferência mudada, o documento abre como sempre abriu", async ({ app }) => {
  await app.launch({ documents });
  await expect(app.workspace).toHaveClass(/sidebar-open/);
  await expect(app.workspace).not.toHaveClass(/night/);
  await expect(app.workspace.locator(".spread")).toHaveCount(0);
  await expectZoom(app, "Automático (até 125%)");
});

test("a mudança nas Configurações vale na hora e vai para o Rust", async ({ app }) => {
  await app.launch({ documents });
  const { page } = app;
  await page.keyboard.press("Control+,");
  const dialog = page.getByRole("dialog", { name: "Configurações" });
  await dialog.getByLabel("Tema").selectOption("Claro");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await dialog.getByLabel("Zoom").selectOption("Ajustar à largura");
  await dialog.getByText("Mostrar o painel lateral").click();
  await expect(dialog.getByLabel("Mostrar o painel lateral")).not.toBeChecked();
  expect((await app.calls("update_settings")).map(({ args }) => args.changes)).toEqual([
    { appearance: { theme: "light" } },
    { reading: { zoom: "page-width" } },
    { reading: { sidebar: false } },
  ]);
  await expect(app.workspace, "o documento aberto fica como está").toHaveClass(/sidebar-open/);

  await page.keyboard.press("Escape");
  await expect(area(app)).toBeFocused();
  await page.keyboard.press("Control+,");
  await expect(dialog.getByLabel("Tema"), "a tela reabre com o que vale").toHaveValue("light");
});

test("a preferência que não pôde ser guardada vale mesmo assim, e a pessoa é avisada", async ({
  app,
}) => {
  await app.launch({ failures: { update_settings: "disk_full" } });
  await chooseAppearance(app, "Claro");
  await expect(app.page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(app.page.locator(".toast-warning")).toContainText("vale só até o Violeta fechar");
});

test("a página já nasce no tema escolhido, sem esperar o Rust responder", async ({ app }) => {
  await app.launch({
    settings: { appearance: { theme: "light" } },
    delays: { start_session: 1500 },
  });
  expect(await theme(app)).toBe("light");
  await expect(app.page.getByRole("button", { name: "Abrir PDF", exact: true })).toHaveCount(0);
});

test("com o tema do sistema, a página muda junto com ele", async ({ app }) => {
  await app.launch();
  await expect(app.page.locator("html")).toHaveAttribute("data-theme", "dark");
  await app.page.emulateMedia({ colorScheme: "light" });
  await expect(app.page.locator("html")).toHaveAttribute("data-theme", "light");
  // O menu é uma escolha: daí em diante o tema é ela, e não o do sistema.
  await chooseAppearance(app, "Escuro");
  await expect(app.page.locator("html")).toHaveAttribute("data-theme", "dark");
  await app.page.getByRole("button", { name: "Aparência" }).click();
  await expect(app.page.getByRole("menuitemradio", { name: "Escuro" })).toBeChecked();
  const [change] = await app.calls("update_settings");
  expect(change?.args.changes).toEqual({ appearance: { theme: "dark" } });
});

test("o tema guardado por uma versão antiga passa às preferências, uma vez só", async ({ app }) => {
  await app.page.addInitScript(() => {
    if (sessionStorage.getItem("semeado")) return;
    sessionStorage.setItem("semeado", "sim");
    localStorage.setItem("violeta.theme", "light");
  });
  await app.launch();
  const open = app.page.getByRole("button", { name: "Abrir PDF", exact: true });
  await expect(open).toBeVisible();
  expect(await theme(app)).toBe("light");
  const [change] = await app.calls("update_settings");
  expect(change?.args.changes).toEqual({ appearance: { theme: "light" } });
  await app.page.reload();
  await expect(open).toBeVisible();
  expect(await app.calls("update_settings"), "na partida seguinte, nada a trazer").toEqual([]);
});

test("Tornar padrão abre a tela do Windows, e a falha em abri-la aparece", async ({ app }) => {
  await app.launch({ failures: { open_default_apps: "io" } });
  await expect(appMenu(app)).toBeVisible();
  await app.page.keyboard.press("Control+,");
  const dialog = app.page.getByRole("dialog", { name: "Configurações" });
  await dialog.getByRole("button", { name: "Tornar padrão" }).click();
  await expect(app.page.locator(".toast-error")).toBeVisible();
  expect(await app.calls("open_default_apps")).toHaveLength(1);
});

test("o aviso de anexos pode ser desligado", async ({ app }) => {
  const attached = listing({ attachments: [attachment()] });
  await app.launch({
    documents: documents.map((document) => ({ ...document, listing: attached })),
    settings: { attachments: { notice: false } },
  });
  await expect(app.page.locator(".attachments-button .badge")).toHaveText("1");
  await expect(app.page.locator(".toast")).toHaveCount(0);
});

test("a lista de atalhos abre sem documento, com o F1 e pelo menu", async ({ app }) => {
  await app.launch();
  const { page } = app;
  const dialog = page.getByRole("dialog", { name: "Atalhos de teclado" });
  await expect(appMenu(app)).toBeVisible();
  await page.keyboard.press("F1");
  await expect(dialog.locator(".shortcut", { hasText: "Próxima página" })).toHaveText(
    "Próxima páginaN ou J",
  );
  await expect(dialog.locator(".shortcut", { hasText: "Tela cheia" })).toHaveText("Tela cheiaF11");
  await page.keyboard.press("Escape");
  await openMenuItem(app, "Atalhos de teclado");
  await expect(dialog).toBeVisible();
});

test("a tela Sobre mostra as versões, copia o diagnóstico e abre as licenças", async ({ app }) => {
  await app.page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await app.launch();
  const { page } = app;
  await openMenuItem(app, "Sobre o Violeta PDF");
  const dialog = page.getByRole("dialog", { name: "Violeta PDF" });
  await expect(dialog).toContainText("147.0.1");
  await dialog.getByRole("button", { name: "Copiar diagnóstico" }).click();
  await expect(page.locator(".toast-success")).toBeVisible();
  expect(await app.clipboard()).toMatch(
    /^Violeta PDF: 0\.1\.0\nWebView2: 147\.0\.1\nSistema: Windows 11\npdf\.js: \d+\.\d+\.\d+\n\nÚltimos registros:\n\[INFO\] violeta-pdf 0\.1\.0\n\[WARN\] simulated$/,
  );
  await dialog.getByRole("button", { name: "Abrir pasta de logs" }).click();
  await expect.poll(async () => (await app.calls("show_log_folder")).length).toBe(1);
  await dialog.getByRole("button", { name: "Licenças" }).click();
  await expect(page.getByRole("dialog", { name: "Licenças" })).toContainText("Apache License 2.0");
});

test("a cópia alterada do pdf.js diz que foi alterada", async ({ app }) => {
  await app.launch();
  const worker = await app.page.evaluate(async () => {
    const response = await fetch("/pdfjs/pdf.worker.min.mjs");
    return response.text();
  });
  expect(worker.slice(0, 60)).toContain("This file was modified by Violeta PDF");
});

test("na janela mínima, as telas cabem e rolam só para baixo", async ({ app }) => {
  await app.page.setViewportSize({ width: 720, height: 480 });
  await app.launch();
  await expect(appMenu(app)).toBeVisible();
  const { page } = app;
  for (const [key, name] of [
    ["Control+,", "Configurações"],
    ["F1", "Atalhos de teclado"],
  ] as const) {
    await page.keyboard.press(key);
    const dialog = page.getByRole("dialog", { name });
    await expect(dialog.getByRole("button", { name: "Fechar" }).last()).toBeInViewport();
    const sideways = await dialog
      .locator(".modal-body")
      .evaluate((body) => body.scrollWidth > body.clientWidth);
    expect(sideways, name).toBe(false);
    await page.keyboard.press("Escape");
  }
});

test("o documento aberto depois da mudança segue a preferência nova", async ({ app }) => {
  await app.launch({
    documents: [...documents, { name: "anexo.pdf", bytes: textPdf("Anexo", 2), later: true }],
  });
  await app.page.keyboard.press("Control+,");
  await app.page.getByRole("combobox", { name: "Zoom" }).selectOption("Ajustar à largura");
  await app.page.keyboard.press("Escape");
  await app.deliver("anexo.pdf");
  await app.waitForPage();
  await expectFittedWidth(app);
});
