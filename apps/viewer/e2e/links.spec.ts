// Os links que saem do documento. A pergunta é uma janela do sistema, aberta pelo Rust
// (`links.rs`): daqui se confere o que ele recebe, a dica do destino e a lista de sites.

import type { ViewerApp } from "./app";
import { attachment, expect, listing, test } from "./app";
import { buildPdf } from "./pdf";
import { settle } from "./view";

const documents = [
  {
    name: "edital.pdf",
    bytes: buildPdf({
      pages: [
        {
          lines: ["www.banco.com.br", "clique aqui", "volte ao fim"],
          links: [
            { rect: { x: 55, y: 768, width: 200, height: 15 }, url: "https://exemplo.net/entrar" },
            { rect: { x: 55, y: 750, width: 200, height: 15 }, url: "mailto:ana@exemplo.net" },
            { rect: { x: 55, y: 732, width: 200, height: 15 }, page: 2 },
          ],
        },
        { lines: ["fim"] },
      ],
      outline: [
        { title: "Portal", url: "https://portal.exemplo.net/" },
        { title: "Fim", page: 2 },
      ],
    }),
  },
];

const link = (app: ViewerApp, index: number) =>
  app.workspace.locator(".linkAnnotation a").nth(index);

const hint = (app: ViewerApp) => app.page.locator(".link-hint");

const opened = async (app: ViewerApp) =>
  (await app.calls("open_external_link")).map(({ args }) => args);

test("o link vai ao Rust com o texto que a página mostra nele", async ({ app }) => {
  await app.launch({ documents });
  await link(app, 0).click();
  await link(app, 1).click();
  await expect
    .poll(() => opened(app))
    .toEqual([
      { url: "https://exemplo.net/entrar", label: "www.banco.com.br" },
      { url: "mailto:ana@exemplo.net", label: "clique aqui" },
    ]);
  await link(app, 2).click();
  await expect(app.page.getByLabel("Página atual")).toHaveValue("2");
  expect(await opened(app), "o link interno não sai do app").toHaveLength(2);
});

test("o sumário também leva o título do item, e mostra o destino", async ({ app }) => {
  await app.launch({ documents });
  await app.page.getByRole("tab", { name: "Sumário" }).click();
  const portal = app.workspace.getByText("Portal", { exact: true });
  await portal.hover();
  await expect(hint(app)).toHaveText("https://portal.exemplo.net/");
  await portal.click();
  await expect
    .poll(() => opened(app))
    .toEqual([{ url: "https://portal.exemplo.net/", label: "Portal" }]);
  await app.workspace.getByText("Fim", { exact: true }).hover();
  await expect(hint(app)).toBeHidden();
});

test("o destino aparece com o mouse e com o foco, com o site em destaque", async ({ app }) => {
  await app.launch({ documents });
  await link(app, 0).hover();
  await expect(hint(app)).toHaveText("https://exemplo.net/entrar");
  await expect(hint(app).locator("strong")).toHaveText("exemplo.net");
  await link(app, 2).hover();
  await expect(hint(app), "o link interno não tem destino de fora").toBeHidden();

  await link(app, 1).focus();
  await expect(hint(app)).toHaveText("E-mail para ana@exemplo.net");
  await app.page.keyboard.press("Tab");
  await expect(hint(app)).toBeHidden();
});

test("a dica cabe na janela estreita, mesmo com um endereço enorme", async ({ app }) => {
  await app.page.setViewportSize({ width: 720, height: 600 });
  const url = `https://exemplo.net/${"caminho/".repeat(60)}`;
  await app.launch({
    documents: [
      {
        name: "longo.pdf",
        bytes: buildPdf({
          pages: [{ links: [{ rect: { x: 55, y: 700, width: 300, height: 60 }, url }] }],
        }),
      },
    ],
  });
  await settle(app);
  await link(app, 0).hover();
  await expect(hint(app)).toBeVisible();
  const { width, height } = await hint(app).evaluate((node) => node.getBoundingClientRect());
  expect(width).toBeLessThan(720);
  expect(height, "numa linha só").toBeLessThan(40);
});

test("os sites que abrem sem perguntar aparecem nas Configurações e saem de lá", async ({
  app,
}) => {
  await app.launch({ documents });
  const { page } = app;
  const dialog = page.getByRole("dialog", { name: "Configurações" });
  await page.keyboard.press("Control+,");
  await expect(dialog.getByText("Nenhum site abre sem perguntar.")).toBeVisible();
  await page.keyboard.press("Escape");

  const settings = await page.evaluate(() => window.startupSettings);
  await app.emit("settings-changed", {
    ...settings,
    links: { trustedSites: ["exemplo.net", "gov.br"] },
  });
  await page.keyboard.press("Control+,");
  const ask = (site: string) =>
    dialog.getByRole("button", { name: `Voltar a perguntar antes de abrir ${site}` });
  await ask("exemplo.net").press("Enter");
  await expect(ask("exemplo.net")).toHaveCount(0);
  await expect(ask("gov.br"), "o foco segue na lista").toBeFocused();
  await ask("gov.br").press("Enter");
  await expect(dialog.getByText("Nenhum site abre sem perguntar.")).toBeVisible();
  expect((await app.calls("update_settings")).map(({ args }) => args.changes)).toEqual([
    { links: { trustedSites: ["gov.br"] } },
    { links: { trustedSites: [] } },
  ]);
  expect(await dialog.evaluate((node) => node.contains(document.activeElement))).toBe(true);
});

test("o botão do meio abre o link de fora pelo mesmo caminho do clique", async ({ app }) => {
  await app.launch({ documents });
  await link(app, 0).click({ button: "middle" });
  await expect
    .poll(() => opened(app))
    .toEqual([{ url: "https://exemplo.net/entrar", label: "www.banco.com.br" }]);
  await link(app, 2).click({ button: "middle" });
  await settle(app);
  expect(await opened(app)).toHaveLength(1);
  expect(app.page.context().pages(), "nenhuma janela nova").toHaveLength(1);
});

test.describe("o que o documento pede num link", () => {
  const actions = [
    "/S /Named /N /LastPage",
    "/S /Named /N /Print",
    "/S /GoTo /D (nao-existe)",
    "/S /GoToR /F (outro.pdf) /D [0 /Fit]",
    "/S /Named /N /Quit",
    "/S /GoToE /T << /R /C /N (nota.xml) >>",
  ];

  const rect = (index: number) => ({ x: 55, y: 700 - index * 40, width: 200, height: 20 });

  test.beforeEach(async ({ app }) => {
    const back = { rect: rect(0), action: "/S /Named /N /GoBack" };
    const bytes = buildPdf({
      pages: [
        { links: actions.map((action, index) => ({ rect: rect(index), action })) },
        { lines: ["meio"] },
        { lines: ["fim"], links: [back] },
      ],
      attachments: ["nota.xml"],
    });
    const listed = listing({ attachments: [attachment()] });
    await app.launch({ documents: [{ name: "edital.pdf", bytes, listing: listed }] });
  });

  /** Clica no link da página atual que traz a ação de número `index`. */
  async function follow(app: ViewerApp, index: number, page = 1): Promise<void> {
    await app.workspace
      .locator(`.page[data-page-number="${page}"] .linkAnnotation`)
      .nth(index)
      .click();
  }

  const toast = (app: ViewerApp) => app.page.locator(".toast", { hasText: "link" });

  test("ir à última página, e voltar dela", async ({ app }) => {
    await follow(app, 0);
    await expect(app.page.getByLabel("Página atual")).toHaveValue("3");
    await follow(app, 0, 3);
    await expect(app.page.getByLabel("Página atual")).toHaveValue("1");
  });

  test("imprimir", async ({ app }) => {
    await follow(app, 1);
    await expect(app.page.getByRole("dialog", { name: "Imprimir" })).toBeVisible();
  });

  test("o que não dá para seguir é dito, e a leitura fica onde estava", async ({ app }) => {
    await follow(app, 2);
    await expect(toast(app)).toContainText("não existe no documento");
    await follow(app, 3);
    await expect(toast(app).last()).toContainText("leva a outro arquivo");
    await toast(app).last().getByRole("button", { name: "Fechar aviso" }).click();
    await expect(toast(app)).toHaveCount(1);
    await follow(app, 4);
    await expect(toast(app).last()).toContainText("uma ação que o visualizador não faz");
    await expect(app.page.getByLabel("Página atual")).toHaveValue("1");
    expect(await opened(app)).toEqual([]);
  });

  test("o link para um anexo abre a gaveta", async ({ app }) => {
    await follow(app, 5);
    await expect(app.page.locator(".drawer")).toBeVisible();
  });
});
