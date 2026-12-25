import type { Locator } from "@playwright/test";

import { selectBetween } from "./annotating";
import { expect, test, type ViewerApp } from "./app";
import { buildPdf, type PdfSpec, textPdf } from "./pdf";
import { goToPage } from "./view";

declare global {
  interface Window {
    /** Só existe nestes testes: se o app calou o menu do navegador em cada clique direito. */
    nativeMenus: boolean[];
  }
}

test.beforeEach(({ context }) => context.grantPermissions(["clipboard-read", "clipboard-write"]));

const menu = (app: ViewerApp) => app.page.getByRole("menu");
const items = (app: ViewerApp) => menu(app).locator(".menu-label");
const choose = (app: ViewerApp, name: string) => menu(app).getByText(name, { exact: true }).click();
const rightClick = (target: Locator, position?: { x: number; y: number }) =>
  target.click({ button: "right", force: true, ...(position ? { position } : {}) });

const open = (app: ViewerApp, spec: PdfSpec) =>
  app.launch({ documents: [{ name: "parecer.pdf", bytes: buildPdf(spec) }] });

/** Um ponto da página sem texto, link nem campo. */
const BLANK = { x: 500, y: 300 };

test("o menu do navegador não abre em lugar nenhum", async ({ app }) => {
  await app.launch({ documents: [{ name: "a.pdf", bytes: textPdf("A", 2) }] });
  await app.page.evaluate(() => {
    window.nativeMenus = [];
    window.addEventListener("contextmenu", (event) => {
      window.nativeMenus.push(!event.defaultPrevented);
    });
  });
  const places = [
    app.page.locator(".brand"),
    app.page.locator(".topbar-spacer"),
    app.page.getByRole("button", { name: "Página anterior" }),
    app.page.locator(".page-total"),
    app.page.locator(".sidebar-slot"),
    app.workspace.locator(".page").first(),
    app.tab("a.pdf"),
  ];
  for (const place of places) await rightClick(place, { x: 3, y: 3 });
  await rightClick(menu(app).getByText("Fechar", { exact: true }));
  expect(await app.page.evaluate(() => window.nativeMenus)).toEqual(
    Array.from({ length: places.length + 1 }, () => false),
  );
});

test("sobre a seleção: copiar e buscar o trecho", async ({ app }) => {
  await open(app, { pages: [{ lines: ["limite de crédito", "o limite vale"] }] });
  const line = app.workspace.getByText("limite de crédito");
  await line.dblclick({ position: { x: 10, y: 8 } });
  await rightClick(line, { x: 10, y: 8 });
  await expect(items(app)).toHaveText([
    "Copiar",
    "Copiar com referência",
    "Buscar no documento",
    "Amarelo",
    "Verde",
    "Azul",
    "Rosa",
    "Laranja",
  ]);
  await choose(app, "Copiar");
  await expect(menu(app)).toHaveCount(0);
  expect((await app.clipboard()).trim()).toBe("limite");

  await rightClick(line, { x: 10, y: 8 });
  await choose(app, "Buscar no documento");
  await expect(app.page.getByRole("searchbox")).toHaveValue("limite");
  await expect(app.page.locator(".search-count")).toHaveText("1 de 2");
});

test.describe("copiar com referência", () => {
  const pages = [
    { lines: ["Capa"] },
    { lines: ["O limite de crédito", "vale por um ano."] },
    { lines: ["E pode ser revisto."] },
  ];

  /** Copia o que está selecionado, com o ponteiro sobre `line`. */
  async function quote(app: ViewerApp, line: string): Promise<string> {
    await rightClick(app.workspace.getByText(line, { exact: true }), { x: 10, y: 8 });
    await choose(app, "Copiar com referência");
    await expect(app.page.getByText("Trecho copiado com a referência.")).toBeVisible();
    return app.clipboard();
  }

  test("leva o trecho, o arquivo e a página, numa linha só", async ({ app }) => {
    await open(app, { pages });
    await goToPage(app, 2);
    await selectBetween(app, "O limite de crédito", "vale por um ano.");
    expect(await quote(app, "O limite de crédito")).toBe(
      '"O limite de crédito vale por um ano." (parecer.pdf, p. 2)',
    );
  });

  test("usa o rótulo que o documento dá às páginas, e diz as duas de um trecho partido", async ({
    app,
  }) => {
    await open(app, { pages, pageLabels: "<< /Nums [0 << /S /r >> 1 << /S /D /St 12 >>] >>" });
    await goToPage(app, "12");
    await selectBetween(app, "vale por um ano.", "E pode ser revisto.");
    expect(await quote(app, "vale por um ano.")).toBe(
      '"vale por um ano. E pode ser revisto." (parecer.pdf, p. 12-13)',
    );
  });

  test("com o documento inteiro selecionado, não há trecho a citar", async ({ app }) => {
    await open(app, { pages });
    await app.page.keyboard.press("Control+a");
    await rightClick(app.workspace.getByText("Capa", { exact: true }), { x: 10, y: 8 });
    await expect(items(app).first()).toHaveText("Copiar");
    await expect(items(app).filter({ hasText: "referência" })).toHaveCount(0);
  });
});

test("sobre um link: abrir pelo Rust, copiar o endereço ou ir ao destino", async ({ app }) => {
  const rect = (y: number) => ({ x: 60, y, width: 200, height: 30 });
  await open(app, {
    pages: [
      {
        links: [
          { rect: rect(700), url: "https://exemplo.com.br/edital" },
          { rect: rect(640), url: "mailto:ana@exemplo.com.br" },
          { rect: rect(580), page: 2 },
        ],
      },
      { lines: ["destino"] },
    ],
  });
  const links = app.workspace.locator(".annotationLayer a");
  await rightClick(links.nth(0));
  await expect(items(app)).toHaveText(["Abrir link", "Copiar endereço"]);
  await choose(app, "Copiar endereço");
  await expect(app.page.getByText("Endereço copiado.")).toBeVisible();
  expect(await app.clipboard()).toBe("https://exemplo.com.br/edital");
  await rightClick(links.nth(0));
  await choose(app, "Abrir link");
  await expect
    .poll(() => app.calls("open_external_link"))
    .toEqual([
      { command: "open_external_link", args: { url: "https://exemplo.com.br/edital", label: "" } },
    ]);

  await rightClick(links.nth(1));
  await choose(app, "Copiar endereço");
  await expect.poll(() => app.clipboard()).toBe("ana@exemplo.com.br");

  await rightClick(links.nth(2));
  await expect(items(app)).toHaveText(["Ir para o destino"]);
  await choose(app, "Ir para o destino");
  await expect(app.page.getByLabel("Página atual")).toHaveValue("2");
});

test("sobre a página: selecionar tudo copia o documento, e só ele", async ({ app }) => {
  await app.launch({
    documents: [
      { name: "outro.pdf", bytes: textPdf("Outro", 2) },
      { name: "longo.pdf", bytes: textPdf("Longo", 30) },
    ],
  });
  const page = app.workspace.locator(".page").first();
  await rightClick(page, { x: 700, y: 20 });
  await expect(items(app)).toHaveText([
    "Copiar",
    "Selecionar tudo",
    "Copiar região",
    "Ajustar à largura",
    "Página inteira",
    "Girar à direita",
    "Girar à esquerda",
    "Anotar",
    "Marcar esta página",
    "Imprimir…",
    "Propriedades",
  ]);
  await expect(menu(app).getByRole("menuitem", { name: "Copiar", exact: true })).toBeDisabled();
  await choose(app, "Selecionar tudo");
  await rightClick(app.workspace.getByText("Longo, página 1", { exact: true }));
  await choose(app, "Copiar");
  await expect.poll(() => app.clipboard()).toContain("Longo, página 30");
  const copied = await app.clipboard();
  expect(copied, "nem a interface nem a outra aba").not.toMatch(/Violeta|Outro|Anexos/);
});

test("Ctrl+A seleciona o documento ativo, e não a interface", async ({ app }) => {
  await app.launch({
    documents: [
      { name: "outro.pdf", bytes: textPdf("Outro", 2) },
      { name: "longo.pdf", bytes: textPdf("Longo", 30) },
    ],
  });
  await app.page.getByRole("button", { name: "Mais opções" }).focus();
  await app.page.keyboard.press("Control+a");
  const selected = await app.page.evaluate(() => document.getSelection()?.toString() ?? "");
  expect(selected).toContain("Longo, página 1");
  expect(selected).not.toMatch(/Páginas|Sumário|Anexos|outro\.pdf/);
  await app.page.keyboard.press("Control+c");
  await expect.poll(() => app.clipboard()).toContain("Longo, página 30");
  expect(await app.clipboard()).not.toContain("Outro");

  const search = app.page.getByRole("searchbox");
  await search.fill("crédito");
  await search.press("Control+a");
  await app.page.keyboard.type("x");
  await expect(search, "no campo, o Ctrl+A é do campo").toHaveValue("x");
});

test("Ctrl+A não seleciona a interface com um menu aberto nem sem documento", async ({ app }) => {
  const selected = () => app.page.evaluate(() => document.getSelection()?.toString() ?? "");
  await open(app, { pages: [{ lines: ["texto"] }] });
  await app.page.getByRole("button", { name: "Mais opções" }).click();
  await expect(menu(app)).toBeVisible();
  await app.page.keyboard.press("Control+a");
  expect(await selected()).toBe("");
  await app.page.keyboard.press("Escape");
  await app.page.keyboard.press("Control+w");
  await expect(app.page.locator(".welcome")).toBeVisible();
  await app.page.keyboard.press("Control+a");
  expect(await selected()).toBe("");
});

test("o clique direito em outro ponto leva o menu para lá", async ({ app }) => {
  await open(app, { pages: [{ lines: ["texto"] }] });
  await app.page.mouse.click(600, 500, { button: "right" });
  await expect(menu(app)).toHaveCount(1);
  await app.page.mouse.click(420, 420, { button: "right" });
  await expect(menu(app)).toHaveCount(1);
  await expect.poll(async () => (await menu(app).boundingBox())?.x).toBeCloseTo(420, 0);
  await app.page.mouse.click(400, 400);
  await expect(menu(app)).toHaveCount(0);
});

test("sobre a página: zoom, rotação, propriedades e impressão", async ({ app }) => {
  await open(app, { pages: [{ lines: ["texto"] }] });
  const page = app.workspace.locator(".page").first();
  await rightClick(page, BLANK);
  await choose(app, "Página inteira");
  await rightClick(page, { x: 200, y: 200 });
  await expect(menu(app).getByRole("menuitemradio", { name: "Página inteira" })).toBeChecked();
  await choose(app, "Girar à direita");
  await expect
    .poll(async () => {
      const box = await page.boundingBox();
      return (box?.width ?? 0) > (box?.height ?? 0);
    })
    .toBe(true);
  const dialog = app.page.locator("dialog[open]");
  await rightClick(page, { x: 200, y: 200 });
  await choose(app, "Propriedades");
  await expect(dialog).toContainText("Tamanho da página");
  await app.page.keyboard.press("Escape");
  await rightClick(page, { x: 200, y: 200 });
  await choose(app, "Imprimir…");
  await expect(dialog).toContainText("Ajustar à folha");
});

test("sobre a aba: fechar as outras, as da direita, pasta e caminho", async ({ app }) => {
  await app.launch({
    documents: ["a", "b", "c", "d"].map((name) => ({
      name: `${name}.pdf`,
      bytes: textPdf(name, 1),
    })),
  });
  const names = app.page.locator(".tab-name");
  await rightClick(app.tab("d.pdf"));
  await expect(menu(app).getByRole("menuitem", { name: "Fechar as da direita" })).toBeDisabled();
  await choose(app, "Copiar caminho");
  await expect(app.page.getByText("Caminho copiado.")).toBeVisible();
  expect(await app.clipboard()).toBe("C:\\Documentos\\d.pdf");

  // A ativa é a "d", que fecha: a aba clicada assume o lugar dela.
  await rightClick(app.tab("c.pdf"));
  await choose(app, "Fechar as da direita");
  await expect(names).toHaveText(["a.pdf", "b.pdf", "c.pdf"]);
  await expect(app.page.locator(".tab.active")).toHaveText("c.pdf");

  await rightClick(app.tab("b.pdf"));
  await choose(app, "Mostrar na pasta");
  await expect
    .poll(() => app.calls("show_in_folder"))
    .toEqual([{ command: "show_in_folder", args: { documentId: 2 } }]);

  await rightClick(app.tab("b.pdf"));
  await choose(app, "Fechar as outras");
  await expect(names).toHaveText(["b.pdf"]);
  expect((await app.calls("close_document")).map(({ args }) => args.documentId)).toEqual([4, 1, 3]);
  await rightClick(app.tab("b.pdf"));
  await choose(app, "Fechar");
  await expect(app.page.getByRole("button", { name: "Abrir PDF", exact: true })).toBeVisible();
});

test("no campo de texto: recortar, colar e selecionar tudo", async ({ app }) => {
  await open(app, {
    pages: [
      { fields: [{ kind: "text", name: "n", rect: { x: 60, y: 700, width: 300, height: 24 } }] },
    ],
  });
  const search = app.page.getByRole("searchbox");
  await search.fill("crédito");
  await rightClick(search);
  await expect(items(app)).toHaveText(["Recortar", "Copiar", "Colar", "Selecionar tudo"]);
  await expect(menu(app).getByRole("menuitem", { name: "Copiar" })).toBeDisabled();
  await choose(app, "Selecionar tudo");
  await rightClick(search);
  await choose(app, "Recortar");
  await expect(search).toHaveValue("");

  const field = app.workspace.locator(".annotationLayer input");
  await rightClick(field);
  await choose(app, "Colar");
  await expect(field).toHaveValue("crédito");
  await expect(field).toBeFocused();
});

test("dentro de um diálogo o menu funciona, e o Esc fecha só o menu", async ({ app }) => {
  await open(app, { pages: [{ lines: ["texto"] }] });
  await app.page.keyboard.press("Control+p");
  const dialog = app.page.locator("dialog[open]");
  const interval = dialog.getByLabel("Intervalo de páginas");
  await interval.fill("1");
  await rightClick(interval);
  await choose(app, "Selecionar tudo");
  await app.page.keyboard.type("7");
  await expect(interval).toHaveValue("7");
  await rightClick(interval);
  await expect(menu(app)).toBeVisible();
  await app.page.keyboard.press("Escape");
  await expect(menu(app)).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(interval).toBeFocused();
});

for (const key of ["Shift+F10", "ContextMenu"]) {
  test(`${key} abre o menu junto do foco, e o Esc o devolve`, async ({ app }) => {
    await open(app, { pages: [{ lines: ["texto"] }] });
    const container = app.workspace.locator(".viewer-container");
    await expect(container).toBeFocused();
    await app.page.keyboard.press(key);
    await expect(items(app)).toContainText(["Selecionar tudo", "Imprimir…"]);
    const focused = app.page.locator(".menu-item:focus .menu-label");
    await expect(focused, "o primeiro que se pode escolher").toHaveText("Selecionar tudo");
    await app.page.keyboard.press("ArrowDown");
    await expect(focused).toHaveText("Copiar região");
    await app.page.keyboard.press("Escape");
    await expect(menu(app)).toHaveCount(0);
    await expect(container).toBeFocused();

    const tab = app.tab("parecer.pdf");
    await tab.focus();
    await app.page.keyboard.press(key);
    await expect(items(app)).toContainText(["Fechar as outras"]);
    const box = await menu(app).boundingBox();
    const anchor = await tab.boundingBox();
    expect(Math.abs((box?.x ?? 0) - (anchor?.x ?? 0)), "sob a aba").toBeLessThan(20);
    expect(Math.abs((box?.y ?? 0) - (anchor?.y ?? 0) - (anchor?.height ?? 0))).toBeLessThan(20);
  });
}

test("junto da borda, o menu abre para dentro da janela", async ({ app }) => {
  await app.page.setViewportSize({ width: 720, height: 480 });
  await open(app, { pages: [{ lines: ["texto"] }] });
  await app.page.mouse.click(700, 470, { button: "right" });
  await expect(menu(app)).toBeInViewport({ ratio: 1 });
});
