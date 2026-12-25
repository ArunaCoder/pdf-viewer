import type { Attachment } from "../src/ipc";
import { attachment, expect, type LaunchOptions, listing, test, type ViewerApp } from "./app";
import { textPdf } from "./pdf";

/** Uma lista de tipos misturados, com um executável no meio e pastas. */
const MIXED: Attachment[] = [
  attachment({ id: 1, name: "nota 10.xml", declaredSize: 100 }),
  attachment({ id: 2, name: "nota 9.xml", declaredSize: 900 }),
  attachment({
    id: 3,
    name: "instalador.exe",
    kind: "other",
    declaredSize: 5000,
    open: { verdict: "blocked" },
  }),
  attachment({ id: 4, name: "contrato.pdf", kind: "pdf", declaredSize: 300 }),
  attachment({ id: 5, name: "foto.png", kind: "image", imageType: "image/png" }),
  attachment({ id: 6, name: "Petição.docx", kind: "document" }),
  attachment({ id: 7, name: "ata.pdf", kind: "pdf", folder: ["Reuniões"] }),
  attachment({ id: 8, name: "pauta.txt", kind: "text", folder: ["Reuniões", "2023"] }),
];

const BATCH = {
  folder: "D:\\notas",
  place: 8,
  saved: 2,
  skipped: 0,
  suspect: [],
  unmarked: 0,
  failed: [],
};

async function openPanel(app: ViewerApp, attachments: Attachment[], options: LaunchOptions = {}) {
  await app.launch({
    documents: [
      { name: "processo.pdf", bytes: textPdf("Processo", 1), listing: listing({ attachments }) },
    ],
    responses: { save_attachments: BATCH },
    ...options,
  });
  await app.page.keyboard.press("Control+Shift+A");
  const panel = app.workspace.getByRole("complementary", { name: "Anexos" });
  await expect(panel).toBeInViewport();
  return panel;
}

const many = (count: number): Attachment[] =>
  Array.from({ length: count }, (_, index) =>
    attachment({ id: index + 1, name: `nota ${index + 1}.xml` }),
  );

const saved = async (app: ViewerApp) =>
  (await app.calls("save_attachments")).map(({ args }) => args);

test("o filtro procura sem acento em nome e pasta, diz quantos achou e se desfaz com Esc", async ({
  app,
}) => {
  const panel = await openPanel(app, MIXED);
  const names = panel.locator(".attachment-name");
  const filter = panel.getByRole("searchbox", { name: "Filtrar anexos" });
  await expect(names).toHaveCount(8);

  await filter.fill("peticao");
  await expect(names).toHaveText(["Petição.docx"]);
  await expect(panel.getByRole("status")).toHaveText("1 de 8");
  await filter.fill("reunioes");
  await expect(names).toHaveText(["ata.pdf", "pauta.txt"]);
  await filter.fill("inexistente");
  await expect(names).toHaveCount(0);
  await expect(panel).toContainText("Nenhum anexo com esse filtro.");

  await filter.press("Escape");
  await expect(names).toHaveCount(8);
  await expect(filter).toBeFocused();
  await expect(panel, "o Esc que limpa o filtro não fecha o painel").toBeInViewport();
});

test("ordena por nome e por tamanho, e o menu marca a ordem que vale", async ({ app }) => {
  const panel = await openPanel(app, MIXED);
  const names = panel.locator(".attachment-name");
  const sort = panel.getByRole("button", { name: "Ordenar" });
  const choose = async (label: string): Promise<void> => {
    await sort.click();
    await app.page.getByRole("menuitemradio", { name: label }).press("Enter");
    await expect(sort).toBeFocused();
  };

  await choose("Nome");
  await expect(names).toHaveText([
    "contrato.pdf",
    "foto.png",
    "instalador.exe",
    "nota 9.xml",
    "nota 10.xml",
    "Petição.docx",
    "ata.pdf",
    "pauta.txt",
  ]);
  await choose("Tamanho, maior primeiro");
  await expect(names.first()).toHaveText("instalador.exe");
  await sort.click();
  await expect(
    app.page.getByRole("menuitemradio", { name: "Tamanho, maior primeiro" }),
  ).toHaveAttribute("aria-checked", "true");
});

test("salva só os selecionados, inclusive os que o filtro escondeu", async ({ app }) => {
  const panel = await openPanel(app, MIXED);
  await panel.getByRole("checkbox", { name: "Selecionar nota 9.xml" }).click();
  await expect(panel.getByRole("status")).toHaveText("1 selecionado");
  await expect(app.page.getByRole("dialog"), "marcar não abre a prévia").toHaveCount(0);

  await panel.getByRole("searchbox").fill("ata");
  await panel.getByRole("checkbox", { name: "Selecionar todos" }).click();
  await expect(panel.getByRole("status")).toHaveText("1 de 8 · 2 selecionados, 1 fora do filtro");
  await expect(panel.getByRole("row", { name: /ata\.pdf/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  await panel.getByRole("button", { name: "Salvar seleção" }).click();
  await app.page
    .locator(".toast-success")
    .getByRole("button", { name: "Mostrar na pasta" })
    .click();
  await expect.poll(() => app.calls("show_saved")).toMatchObject([{ args: { place: 8 } }]);
  expect(await saved(app)).toEqual([
    { documentId: 1, attachmentIds: [2, 7], includeBlocked: true },
  ]);

  await panel.getByRole("checkbox", { name: "Selecionar todos" }).click();
  await panel.getByRole("button", { name: "Limpar filtro" }).click();
  await panel.getByRole("checkbox", { name: "Selecionar nota 9.xml" }).click();
  await expect(panel.getByRole("button", { name: "Salvar todos" })).toBeVisible();
});

test("o Shift estende a seleção, e a caixa do alto diz quando ela é parcial", async ({ app }) => {
  const panel = await openPanel(app, MIXED);
  const all = panel.getByRole("checkbox", { name: "Selecionar todos" });
  await panel.getByRole("checkbox", { name: "Selecionar nota 9.xml" }).click();
  await panel
    .getByRole("checkbox", { name: "Selecionar foto.png" })
    .click({ modifiers: ["Shift"] });
  await expect(panel.getByRole("status")).toHaveText("4 selecionados");
  expect(await all.evaluate((box: HTMLInputElement) => box.indeterminate)).toBe(true);
  await all.click();
  await expect(panel.getByRole("status")).toHaveText("8 selecionados");
  await expect(all).toBeChecked();
  await all.click();
  await expect(panel.locator(".attachment.selected")).toHaveCount(0);
});

test("o executável escolhido sozinho pergunta antes, e o padrão é não salvar", async ({ app }) => {
  const panel = await openPanel(app, MIXED);
  await panel.getByRole("checkbox", { name: "Selecionar instalador.exe" }).click();
  await panel.getByRole("button", { name: "Salvar seleção" }).click();
  const question = app.page.getByRole("alertdialog");
  await expect(question).toContainText("instalador.exe");
  await expect(question.getByRole("button", { name: "Cancelar" })).toBeFocused();
  await question.getByRole("button", { name: "Salvar mesmo assim" }).click();
  await expect
    .poll(() => saved(app))
    .toEqual([{ documentId: 1, attachmentIds: [3], includeBlocked: true }]);
});

test("o executável se distingue já na lista, e o menu dele não o abre", async ({ app }) => {
  const panel = await openPanel(app, MIXED);
  const row = panel.locator(".attachment", { hasText: "instalador.exe" });
  await expect(row).toContainText("Pode executar código");
  await expect(panel.getByText("Pode executar código")).toHaveCount(1);
  await expect(
    row.getByRole("button", { name: "instalador.exe", exact: true }),
  ).toHaveAccessibleDescription(/Pode executar código/);
  await row.getByRole("button", { name: /^Mais opções/ }).click();
  await expect(
    app.page.getByRole("menuitem", { name: "Abrir com o aplicativo padrão" }),
  ).toBeDisabled();
  await expect(app.page.getByRole("menuitem", { name: "Detalhes" })).toBeVisible();
});

test("o botão direito abre o menu do anexo sob o ponteiro", async ({ app }) => {
  const panel = await openPanel(app, MIXED);
  await panel.locator(".attachment", { hasText: "contrato.pdf" }).click({ button: "right" });
  await expect(app.page.getByRole("menuitem")).toHaveText([
    /Abrir em nova aba/,
    /Detalhes/,
    /Salvar como…/,
    /Abrir com o aplicativo padrão/,
  ]);
  await app.page.getByRole("menuitem", { name: "Salvar como…" }).click();
  await expect
    .poll(async () => (await app.calls("save_attachment")).map(({ args }) => args))
    .toEqual([{ documentId: 1, attachmentId: 4 }]);
});

test("as pastas aparecem como títulos, com os arquivos de cada uma embaixo", async ({ app }) => {
  const panel = await openPanel(app, MIXED);
  await expect(panel.locator(".attachment-folder")).toHaveText([
    "Reuniões1 arquivo",
    "Reuniões › 20231 arquivo",
  ]);
  await expect(
    panel.getByRole("button", { name: "pauta.txt", exact: true }),
  ).toHaveAccessibleDescription(/na pasta Reuniões, 2023/);
});

test("o teclado percorre a lista inteira com uma parada só do Tab", async ({ app }) => {
  const panel = await openPanel(app, MIXED);
  const { keyboard } = app.page;
  const name = (text: string) => panel.getByRole("button", { name: text, exact: true });

  await panel.getByRole("searchbox").press("ArrowDown");
  await expect(name("nota 10.xml")).toBeFocused();
  await keyboard.press("ArrowDown");
  await expect(name("nota 9.xml")).toBeFocused();
  await keyboard.press("Shift+Space");
  await expect(panel.getByRole("status")).toHaveText("1 selecionado");
  await keyboard.press("End");
  await expect(name("pauta.txt"), "o título da pasta não prende o foco").toBeFocused();
  await keyboard.press("ArrowUp");
  await expect(name("ata.pdf")).toBeFocused();
  await keyboard.press("c");
  await expect(name("contrato.pdf"), "a letra leva ao nome que começa com ela").toBeFocused();

  await keyboard.press("ArrowRight");
  await expect(panel.getByRole("button", { name: "Salvar como…: contrato.pdf" })).toBeFocused();
  await keyboard.press("ArrowRight");
  await keyboard.press("ArrowDown");
  await expect(
    panel.getByRole("button", { name: "Mais opções: foto.png" }),
    "a seta mantém a coluna",
  ).toBeFocused();
  await keyboard.press("Control+a");
  await expect(panel.getByRole("status")).toHaveText("8 selecionados");
  await expect(panel.locator('.attachment-list [tabindex="0"]')).toHaveCount(1);
  await keyboard.press("Tab");
  await expect(panel.locator(".attachment-list :focus")).toHaveCount(0);
});

test("milhares de anexos não pesam: só as linhas à vista existem, e o foco não se perde", async ({
  app,
}) => {
  const panel = await openPanel(app, many(5000));
  const rows = panel.locator(".attachment");
  const list = panel.getByRole("grid", { name: "Lista de anexos" });
  await expect(list).toHaveAttribute("aria-rowcount", "5000");
  expect(await rows.count()).toBeLessThan(40);

  const first = panel.getByRole("button", { name: "nota 1.xml", exact: true });
  await first.focus();
  await panel.locator(".drawer-body").evaluate((body) => {
    body.scrollTop = 100_000;
  });
  await expect(panel.getByRole("button", { name: "nota 1620.xml", exact: true })).toBeVisible();
  await expect(first, "a linha com o foco continua no lugar").toBeFocused();
  expect(await rows.count()).toBeLessThan(40);

  await app.page.keyboard.press("ArrowDown");
  const second = panel.getByRole("button", { name: "nota 2.xml", exact: true });
  await expect(second).toBeFocused();
  await expect(second).toBeInViewport();
  await app.page.keyboard.press("End");
  const last = panel.getByRole("button", { name: "nota 5000.xml", exact: true });
  await expect(last).toBeFocused();
  await expect(last).toBeInViewport();
  await expect(panel.getByRole("row", { name: /nota 5000\.xml/ })).toHaveAttribute(
    "aria-rowindex",
    "5000",
  );
});

test("com poucos anexos não há filtro nem caixas a mais", async ({ app }) => {
  const panel = await openPanel(app, MIXED.slice(0, 2));
  await expect(panel.getByRole("checkbox")).toHaveCount(0);
  await expect(panel.getByRole("searchbox")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Salvar todos" })).toBeVisible();
});

for (const width of [1360, 720]) {
  test(`nada na linha passa da borda nem se sobrepõe, em ${width} px`, async ({ app }) => {
    await app.page.setViewportSize({ width, height: 700 });
    const long = attachment({
      id: 9,
      name: `${"relatório de prestação de contas ".repeat(5)}.xlsx`,
      kind: "other",
      description: "Planilha enviada pelo setor financeiro ".repeat(4),
      folder: ["Uma pasta de nome bem comprido", "Com outra dentro dela"],
    });
    const panel = await openPanel(app, [...MIXED, long]);
    const overflow = await panel.evaluate((drawer) => {
      const boxOf = (node: Element) => node.getBoundingClientRect();
      const rows = [...drawer.querySelectorAll(".attachment, .attachment-folder")];
      const outside = rows.flatMap((row) =>
        [...row.querySelectorAll("*")]
          .filter((node) => !node.closest("svg") && !node.classList.contains("visually-hidden"))
          .filter((node) => getComputedStyle(node).visibility !== "hidden")
          .filter((node) => {
            const [inner, outer] = [boxOf(node), boxOf(row)];
            return inner.right > outer.right + 1 || inner.bottom > outer.bottom + 1;
          })
          .map((node) => node.className),
      );
      const stacked = rows.slice(1).filter((row, index) => {
        const above = rows[index];
        return above !== undefined && boxOf(row).top < boxOf(above).bottom;
      });
      return {
        outside,
        stacked: stacked.length,
        sideways: drawer.scrollWidth > drawer.clientWidth,
      };
    });
    expect(overflow).toEqual({ outside: [], stacked: 0, sideways: false });
  });
}
