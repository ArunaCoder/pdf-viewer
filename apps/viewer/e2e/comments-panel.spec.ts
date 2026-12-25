import { pickTool, selectLine, titlePoint } from "./annotating";
import { expect, type FakeDocument, test, type ViewerApp } from "./app";
import { buildPdf, type MarkSpec } from "./pdf";
import { area, goToPage, pageAt, pageField, readingPoint, settle } from "./view";

const LINE = "A operação de crédito exige verificação de limites.";

/** Doze páginas de texto; a primeira linha de cada uma está em y = 772. */
function reviewed(marks: Record<number, MarkSpec[]>): FakeDocument {
  const pages = Array.from({ length: 12 }, (_, index) => ({
    lines: [`Parecer, página ${index + 1}`, ...Array.from({ length: 30 }, () => LINE)],
    marks: marks[index + 1] ?? [],
  }));
  return { name: "parecer.pdf", bytes: buildPdf({ pages }) };
}

const REVIEW: Record<number, MarkSpec[]> = {
  2: [
    {
      subtype: "Text",
      rect: { x: 500, y: 300, width: 20, height: 20 },
      text: "Faltou a certidão.",
      author: "Bia",
    },
    {
      subtype: "Highlight",
      // Sobre "operação de crédito", na segunda linha da página.
      rect: { x: 71, y: 750, width: 102, height: 14 },
      text: "Conferir com a União",
      author: "Ana",
      color: [1, 0.8, 0.2],
      key: "realce",
    },
    {
      subtype: "Text",
      rect: { x: 71, y: 750, width: 20, height: 20 },
      text: "Conferido em 3 de março.",
      author: "Bia",
      replyTo: "realce",
      flags: 2,
    },
    {
      subtype: "Text",
      rect: { x: 71, y: 750, width: 20, height: 20 },
      text: "Accepted set by Bia",
      author: "Bia",
      replyTo: "realce",
      state: "Accepted",
      flags: 2,
    },
  ],
  9: [
    {
      subtype: "Square",
      rect: { x: 100, y: 120, width: 200, height: 80 },
      text: "Trecho em discussão",
      author: "Caio",
    },
  ],
};

const panel = (app: ViewerApp) => app.workspace.getByRole("tabpanel", { name: "Comentários" });
const items = (app: ViewerApp) => panel(app).locator(".comment-button");
const status = (app: ViewerApp) => panel(app).locator(".comments-status");
const filterField = (app: ViewerApp) =>
  panel(app).getByRole("searchbox", { name: "Filtrar comentários" });
const spotlight = (app: ViewerApp, page: number) => pageAt(app, page).locator(".mark-spotlight");

async function openComments(app: ViewerApp): Promise<void> {
  await app.workspace.getByRole("tab", { name: "Comentários" }).click();
  await expect(panel(app)).toBeVisible();
}

/** Espera a moldura aparecer inteira na área de leitura e a mede junto com a página: ela sai logo. */
async function spotlightAt(
  app: ViewerApp,
  page: number,
): Promise<{ frame: DOMRect; page: DOMRect }> {
  const found = await app.page.waitForFunction((page) => {
    const sheet = document.querySelector(`.workspace.active .page[data-page-number="${page}"]`);
    const frame = sheet?.querySelector(".mark-spotlight")?.getBoundingClientRect();
    const view = sheet?.closest(".viewer-container")?.getBoundingClientRect();
    if (!sheet || !frame || !view || frame.top < view.top || frame.bottom > view.bottom) return;
    return { frame: frame.toJSON(), page: sheet.getBoundingClientRect().toJSON() };
  }, page);
  const boxes = await found.jsonValue();
  if (!boxes) throw new Error("spotlight not found");
  return boxes;
}

async function filterBy(app: ViewerApp, name: string): Promise<void> {
  await panel(app).getByRole("button", { name: "Filtrar por tipo ou autor" }).click();
  await app.page.getByRole("menuitemradio", { name, exact: true }).click();
}

test("a lista mostra tipo, autor, data, trecho, texto e respostas, na ordem de leitura", async ({
  app,
}) => {
  await app.launch({ documents: [reviewed(REVIEW)] });
  await openComments(app);
  await expect(status(app)).toHaveText("3 comentários");
  await expect(panel(app).getByRole("heading")).toHaveText(["Página 2", "Página 9"]);
  await expect(items(app).locator(".comment-name")).toHaveText(["Realce", "Nota", "Forma"]);
  const highlight = panel(app).locator(".comment-row").first();
  await expect(highlight.locator(".comment-quote")).toHaveText("operação de crédito");
  await expect(highlight.locator(".comment-button .comment-text")).toHaveText(
    "Conferir com a União",
  );
  await expect(highlight.locator(".comment-button .comment-date")).toHaveText("02/03/2026, 10:00");
  await expect(highlight.locator(".comment-thread li .comment-text")).toHaveText([
    "Conferido em 3 de março.",
    "Aceito",
  ]);
  await expect(
    items(app).first(),
    "o leitor de tela ouve as partes separadas, e as respostas depois",
  ).toHaveAccessibleName(/^Realce Ana .*operação de crédito.* Conferir com a União /);
  await expect(items(app).first()).toHaveAccessibleDescription(
    /^2 respostas Bia Conferido em 3 de março\. /,
  );
});

test("o item leva à anotação e a mostra na página; Alt+← volta ao ponto de leitura", async ({
  app,
}) => {
  await app.launch({ documents: [reviewed(REVIEW)] });
  await openComments(app);
  await settle(app);
  const before = await readingPoint(app);
  await items(app).nth(2).click();
  const { frame, page } = await spotlightAt(app, 9);
  // A página tem 595 pontos de largura; a forma, o meio em x = 200 e a 842 − 160 do alto.
  const scale = page.width / 595;
  const middle = {
    x: (frame.x + frame.width / 2 - page.x) / scale,
    y: (frame.y + frame.height / 2 - page.y) / scale,
  };
  expect(Math.abs(middle.x - 200), "a moldura fica sobre a anotação").toBeLessThan(3);
  expect(Math.abs(middle.y - 682)).toBeLessThan(3);
  await expect(area(app), "com o mouse, o teclado segue no documento").toBeFocused();
  await expect(items(app).nth(2)).toHaveAttribute("aria-current", "true");
  await app.page.keyboard.press("Alt+ArrowLeft");
  await expect
    .poll(async () => {
      const now = await readingPoint(app);
      return now.page === before.page && Math.abs(now.down - before.down) < 0.05;
    })
    .toBe(true);
  await expect(spotlight(app, 9), "a moldura sai sozinha").toHaveCount(0);
});

test("a anotação já à vista é mostrada sem rolar a página", async ({ app }) => {
  await app.launch({ documents: [reviewed(REVIEW)] });
  await openComments(app);
  await goToPage(app, 2);
  await settle(app);
  const before = await area(app).evaluate((element) => element.scrollTop);
  await items(app).first().click();
  await expect(spotlight(app, 2)).toBeVisible();
  expect(await area(app).evaluate((element) => element.scrollTop)).toBe(before);
});

test("com a página girada na tela, a moldura continua sobre a anotação", async ({ app }) => {
  await app.launch({ documents: [reviewed(REVIEW)] });
  await openComments(app);
  await app.page.keyboard.press("Control+r");
  await settle(app);
  await items(app).nth(2).click();
  const { frame, page } = await spotlightAt(app, 9);
  expect(page.width).toBeGreaterThan(page.height);
  expect(frame.height, "a forma, que era larga, ficou em pé").toBeGreaterThan(frame.width);
});

test("as setas andam pelos itens, e o Enter vai sem tirar o foco da lista", async ({ app }) => {
  await app.launch({ documents: [reviewed(REVIEW)] });
  await openComments(app);
  await filterField(app).focus();
  await app.page.keyboard.press("ArrowDown");
  await expect(items(app).nth(0)).toBeFocused();
  await app.page.keyboard.press("ArrowDown");
  await app.page.keyboard.press("ArrowDown");
  await expect(items(app).nth(2)).toBeFocused();
  await app.page.keyboard.press("Enter");
  await expect(pageField(app)).toHaveValue("9");
  await expect(items(app).nth(2)).toBeFocused();
  await app.page.keyboard.press("Home");
  await app.page.keyboard.press("PageDown");
  await expect(items(app).nth(2), "a tela inteira cabe na lista").toBeFocused();
  await app.page.keyboard.press("Home");
  await app.page.keyboard.press("ArrowUp");
  await expect(filterField(app), "acima do primeiro está o filtro").toBeFocused();
});

test("o filtro acha pelo texto, pelo trecho e pela resposta, sem acento, e por tipo e autor", async ({
  app,
}) => {
  await app.launch({ documents: [reviewed(REVIEW)] });
  await openComments(app);
  await expect(panel(app).locator(".comment-quote").first()).toHaveText("operação de crédito");
  for (const query of ["uniao", "OPERACAO", "conferido em"]) {
    await filterField(app).fill(query);
    await expect(items(app).locator(".comment-name")).toHaveText(["Realce"]);
    await expect(status(app)).toHaveText("1 de 3 comentários");
  }
  await filterField(app).fill("não existe");
  await expect(panel(app)).toContainText("Nenhum comentário com este filtro.");
  await panel(app).getByRole("button", { name: "Limpar filtro" }).click();
  await expect(filterField(app)).toBeFocused();
  await expect(items(app)).toHaveCount(3);

  await filterBy(app, "Notas");
  await expect(items(app).locator(".comment-name")).toHaveText(["Nota"]);
  await filterBy(app, "Todos os tipos");
  await filterBy(app, "Bia");
  await expect(items(app).locator(".comment-name"), "quem respondeu também conta").toHaveText([
    "Realce",
    "Nota",
  ]);
});

test("o que se anota agora entra na lista, sai ao desfazer e volta ao refazer", async ({ app }) => {
  await app.launch({
    documents: [reviewed({})],
    settings: { annotation: { author: "Dora" } },
  });
  await openComments(app);
  await expect(panel(app)).toContainText("Nenhum comentário neste documento.");
  await selectLine(app, "Parecer, página 1");
  await app.page.keyboard.press("Control+h");
  await expect(items(app)).toHaveCount(1);
  await expect(items(app)).toContainText("Dora");
  await expect(panel(app).locator(".comment-quote")).toHaveText("Parecer, página 1");
  await expect(status(app)).toHaveText("1 comentário");

  // Um comentário posto pelo menu aparece no mesmo item.
  await pageAt(app, 1).click({ button: "right", position: await titlePoint(app) });
  await app.page.getByRole("menuitem", { name: "Comentar…" }).click();
  await app.page.getByRole("dialog").getByRole("textbox").fill("Rever o título");
  await app.page.getByRole("dialog").getByRole("button", { name: "Salvar" }).click();
  await expect(items(app).locator(".comment-text")).toHaveText("Rever o título");

  await items(app).focus();
  await app.page.keyboard.press("Control+z");
  await expect(items(app).locator(".comment-text")).toHaveCount(0);
  await expect(items(app), "a linha refeita mantém o foco").toBeFocused();
  await app.page.keyboard.press("Control+z");
  await expect(items(app)).toHaveCount(0);
  await expect(panel(app).locator(".comments"), "sem itens, o foco fica no painel").toBeFocused();
  await app.page.keyboard.press("Control+y");
  await expect(items(app)).toHaveCount(1);
});

test("a anotação do arquivo que se apaga ou muda acompanha, com as outras no lugar", async ({
  app,
}) => {
  await app.launch({ documents: [reviewed(REVIEW)] });
  await openComments(app);
  await goToPage(app, 2);
  await settle(app);
  const point = await pageAt(app, 2).evaluate((page) => {
    const scale = page.getBoundingClientRect().width / 595;
    return { x: 120 * scale, y: (842 - 757) * scale };
  });
  await pageAt(app, 2).click({ button: "right", position: point });
  await app.page.getByRole("menuitem", { name: "Editar comentário…" }).click();
  await app.page.getByRole("dialog").getByRole("textbox").fill("Já conferido");
  await app.page.getByRole("dialog").getByRole("button", { name: "Salvar" }).click();
  await expect(items(app).first().locator(".comment-text")).toHaveText("Já conferido");
  await expect(items(app).first(), "autor e trecho continuam os do arquivo").toContainText("Ana");
  await expect(panel(app).locator(".comment-quote").first()).toHaveText("operação de crédito");
  await expect(status(app)).toHaveText("3 comentários");

  await pageAt(app, 2).click({ button: "right", position: point });
  await app.page.getByRole("menuitem", { name: "Apagar" }).click();
  await expect(
    items(app).locator(".comment-text"),
    "a resposta de outra pessoa continua no arquivo, e na lista",
  ).toHaveText(["Conferido em 3 de março.", "Faltou a certidão.", "Trecho em discussão"]);
});

test("a caixa de texto entra na lista com o que está escrito nela", async ({ app }) => {
  await app.launch({ documents: [reviewed({})] });
  await openComments(app);
  await app.page.keyboard.press("Control+e");
  await pickTool(app, "Texto");
  await pageAt(app, 1).click({ position: { x: 200, y: 500 } });
  await app.page.keyboard.type("De acordo");
  await app.page.keyboard.press("Escape");
  await expect(items(app).locator(".comment-name")).toHaveText("Texto");
  await expect(items(app).locator(".comment-text")).toHaveText("De acordo");
});

test("uma página que não se lê não esconde os comentários das outras", async ({ app }) => {
  const mark: MarkSpec = {
    subtype: "Text",
    rect: { x: 60, y: 600, width: 20, height: 20 },
    text: "Conferir",
  };
  const pages = [{ marks: [mark] }, { marks: [mark] }, { missing: true }];
  await app.launch({ documents: [{ name: "danificado.pdf", bytes: buildPdf({ pages }) }] });
  await openComments(app);
  await expect(panel(app).getByRole("heading")).toHaveText(["Página 1", "Página 2"]);
});

test("num documento com centenas de comentários, eles entram por partes", async ({ app }) => {
  const many = Array.from({ length: 450 }, (_, index) => ({
    subtype: "Text" as const,
    rect: { x: 50, y: 800 - index, width: 10, height: 10 },
    text: `Observação ${index + 1}`,
  }));
  await app.launch({ documents: [reviewed({ 1: many })] });
  await openComments(app);
  await expect(status(app)).toHaveText("450 comentários");
  await expect(items(app)).toHaveCount(200);
  const more = panel(app).getByRole("button", { name: "Mostrar mais" });
  await more.click();
  await expect(items(app)).toHaveCount(400);
  await expect(items(app).nth(200), "segue-se do primeiro que entrou").toBeFocused();
  await more.click();
  await expect(items(app)).toHaveCount(450);
  await expect(more).toBeHidden();
});

test("na largura original da barra lateral, o nome de cada seção cabe inteiro", async ({ app }) => {
  await app.launch({ documents: [reviewed(REVIEW)] });
  for (const name of ["Páginas", "Sumário", "Busca", "Comentários"]) {
    await app.workspace.getByRole("tab", { name }).click();
    const label = app.workspace.locator(".segment.active .segment-label");
    await expect(label).toHaveText(name);
    const cut = await label.evaluate((node) => node.scrollWidth - node.clientWidth);
    expect(cut, name).toBeLessThanOrEqual(0);
  }
});

test("em 720 px a faixa das seções e a lista cabem na barra lateral", async ({ app }) => {
  await app.page.setViewportSize({ width: 720, height: 700 });
  await app.launch({ documents: [reviewed(REVIEW)] });
  await app.page.keyboard.press("F4");
  await openComments(app);
  await expect(items(app)).toHaveCount(3);
  const overflow = await app.workspace
    .locator(".sidebar-root")
    .evaluate((sidebar) =>
      [
        ...sidebar.querySelectorAll<HTMLElement>(
          ".segmented, .segment, .sidebar-panel:not([hidden])",
        ),
      ]
        .filter((node) => node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.className),
    );
  expect(overflow).toEqual([]);
});
