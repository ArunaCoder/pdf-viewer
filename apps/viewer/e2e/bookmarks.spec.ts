import { expect, type FakeDocument, test, type ViewerApp } from "./app";
import { textPdf } from "./pdf";
import { area, goToPage, pageAt, pageField, settle } from "./view";

const file = (extra: Partial<FakeDocument> = {}): FakeDocument => ({
  name: "livro.pdf",
  bytes: textPdf("Livro", 12),
  ...extra,
});

const section = (app: ViewerApp) => app.workspace.getByRole("region", { name: "Seus marcadores" });
const rows = (app: ViewerApp) => section(app).locator(".bookmark-row");
const bookmark = (app: ViewerApp, name: string) =>
  section(app).getByRole("button", { name, exact: true });
const nameField = (app: ViewerApp) =>
  section(app).getByRole("textbox", { name: "Nome do marcador" });

async function openOutline(app: ViewerApp): Promise<void> {
  await app.workspace.getByRole("tab", { name: "Sumário" }).click();
  await expect(section(app)).toBeVisible();
}

/** O que foi mandado guardar por último. */
async function stored(app: ViewerApp): Promise<unknown> {
  return (await app.calls("set_bookmarks")).at(-1)?.args;
}

test("Ctrl+B marca a página sem sair da leitura e, de novo, tira a marca", async ({ app }) => {
  await app.launch({ documents: [file()] });
  await goToPage(app, 4);
  await app.page.keyboard.press("Control+b");
  await expect(app.page.locator(".toast")).toContainText("Página 4 marcada.");
  await expect(area(app), "a leitura segue de onde estava").toBeFocused();
  expect(await stored(app)).toEqual({
    documentId: 1,
    bookmarks: [{ page: 4, name: "Página 4" }],
  });
  await app.page.keyboard.press("Control+b");
  await expect(app.page.locator(".toast").last()).toContainText("Marcador “Página 4” apagado.");
  expect(await stored(app)).toEqual({ documentId: 1, bookmarks: [] });
});

test("o aviso oferece dar um nome, e o nome vai para a lista na ordem das páginas", async ({
  app,
}) => {
  await app.launch({
    documents: [file({ bookmarks: [{ page: 9, name: "Assinaturas" }] })],
    settings: { reading: { sidebar: false } },
  });
  await goToPage(app, 3);
  await app.page.keyboard.press("Control+b");
  await app.page.getByRole("button", { name: "Dar nome" }).click();
  await expect(nameField(app), "a barra lateral se abre no nome").toBeFocused();
  await app.page.keyboard.type("Cláusula de garantia");
  await app.page.keyboard.press("Enter");
  await expect(rows(app)).toHaveText(["Cláusula de garantia3", "Assinaturas9"]);
  await expect(bookmark(app, "Cláusula de garantia, página 3")).toBeFocused();
  expect(await stored(app)).toEqual({
    documentId: 1,
    bookmarks: [
      { page: 3, name: "Cláusula de garantia" },
      { page: 9, name: "Assinaturas" },
    ],
  });
});

test("a barra que se abre já com o foco num campo não anda para o lado", async ({ app }) => {
  await app.launch({ documents: [file()], settings: { reading: { sidebar: false } } });
  await app.page.evaluate(() => {
    const moves: number[] = [];
    Object.assign(window, { moves });
    const slot = document.querySelector(".workspace.active .sidebar-slot");
    slot?.addEventListener("scroll", () => moves.push(slot.scrollLeft));
  });
  await app.page.keyboard.press("Control+b");
  await app.page.getByRole("button", { name: "Dar nome" }).click();
  await expect(nameField(app)).toBeFocused();
  await expect
    .poll(() => section(app).evaluate((node) => node.closest(".sidebar-slot")?.clientWidth))
    .toBeGreaterThan(200);
  expect(await app.page.evaluate(() => Reflect.get(window, "moves") as number[])).toEqual([]);
});

test("o marcador leva à página, com volta, e o teclado fica com o documento", async ({ app }) => {
  await app.launch({ documents: [file({ bookmarks: [{ page: 9, name: "Assinaturas" }] })] });
  await openOutline(app);
  await bookmark(app, "Assinaturas, página 9").click();
  await expect(pageField(app)).toHaveValue("9");
  await expect(area(app)).toBeFocused();
  await expect(bookmark(app, "Assinaturas, página 9")).toHaveAttribute("aria-current", "page");
  await app.page.keyboard.press("Alt+ArrowLeft");
  await expect(pageField(app)).toHaveValue("1");
});

test("pelo teclado se muda o nome, se desiste, se apaga e se desfaz", async ({ app }) => {
  await app.launch({
    documents: [
      file({
        bookmarks: [
          { page: 2, name: "Objeto" },
          { page: 9, name: "Assinaturas" },
        ],
      }),
    ],
  });
  await openOutline(app);
  await bookmark(app, "Objeto, página 2").focus();
  await app.page.keyboard.press("F2");
  await app.page.keyboard.type("Outro nome");
  await app.page.keyboard.press("Escape");
  await expect(bookmark(app, "Objeto, página 2"), "Esc mantém o nome").toBeFocused();
  await app.page.keyboard.press("F2");
  await app.page.keyboard.type("Objeto do contrato");
  await app.page.keyboard.press("Enter");
  await expect(bookmark(app, "Objeto do contrato, página 2")).toBeFocused();
  await app.page.keyboard.press("Delete");
  await expect(bookmark(app, "Assinaturas, página 9"), "o foco passa ao vizinho").toBeFocused();
  await expect(rows(app)).toHaveCount(1);
  await app.page.getByRole("button", { name: "Desfazer" }).click();
  await expect(rows(app)).toHaveText(["Objeto do contrato2", "Assinaturas9"]);
});

test("marcar outra página não perde o nome que se escreve", async ({ app }) => {
  await app.launch({ documents: [file({ bookmarks: [{ page: 9, name: "Assinaturas" }] })] });
  await openOutline(app);
  await bookmark(app, "Assinaturas, página 9").focus();
  await app.page.keyboard.press("F2");
  await app.page.keyboard.type("Fim do contrato");
  await app.page.keyboard.press("Control+b");
  await expect(rows(app)).toHaveText(["Página 11", "Fim do contrato9"]);
});

test("o botão da lista marca a página à vista e já pede o nome", async ({ app }) => {
  await app.launch({ documents: [file()] });
  await openOutline(app);
  await expect(section(app)).toContainText("O marcador fica neste computador; o PDF não muda.");
  await goToPage(app, 5);
  const button = section(app).getByRole("button", { name: "Marcar a página 5" });
  await expect(button).toHaveAttribute("aria-pressed", "false");
  await button.click();
  await expect(nameField(app)).toHaveValue("Página 5");
  await app.page.keyboard.type("   ");
  await area(app).click();
  await expect(rows(app), "nome em branco volta ao da página").toHaveText(["Página 55"]);
  await expect(button).toHaveAttribute("aria-pressed", "true");
});

test("o menu do botão direito e o da barra dizem se a página está marcada", async ({ app }) => {
  await app.launch({ documents: [file()] });
  await settle(app);
  await pageAt(app, 1).click({ button: "right", position: { x: 20, y: 400 } });
  await app.page.getByRole("menuitemcheckbox", { name: /^Marcar esta página/ }).click();
  await expect.poll(async () => (await app.calls("set_bookmarks")).length).toBe(1);
  await app.page.getByRole("button", { name: "Mais opções" }).click();
  await expect(
    app.page.getByRole("menuitemcheckbox", { name: /^Marcar esta página/ }),
  ).toBeChecked();
});

test("sem conseguir ler os marcadores guardados, nada é gravado por cima deles", async ({
  app,
}) => {
  await app.launch({
    documents: [file({ bookmarks: [{ page: 9, name: "Assinaturas" }] })],
    failures: { list_bookmarks: "internal" },
  });
  await app.page.keyboard.press("Control+b");
  await expect(app.page.locator(".toast")).toContainText(
    "Não foi possível ler os marcadores deste documento.",
  );
  expect(await app.calls("set_bookmarks")).toEqual([]);
});

test("no PDF que veio de um anexo, os marcadores valem enquanto ele está aberto", async ({
  app,
}) => {
  await app.launch({ documents: [file({ fromAttachment: true })] });
  await openOutline(app);
  await expect(section(app)).toContainText("valem enquanto ele estiver aberto");
  await app.page.keyboard.press("Control+b");
  await expect(rows(app)).toHaveCount(1);
  await expect(section(app)).toContainText("valem enquanto ele estiver aberto");
});

test("apagar o histórico avisa dos marcadores, e os da aba aberta duram só com ela", async ({
  app,
}) => {
  await app.launch({ documents: [file({ bookmarks: [{ page: 9, name: "Assinaturas" }] })] });
  await openOutline(app);
  await expect(rows(app)).toHaveCount(1);
  await app.page.keyboard.press("Control+,");
  await app.page.getByRole("button", { name: "Apagar o histórico de leitura" }).click();
  const question = app.page.getByRole("dialog", { name: "Apagar o histórico de leitura?" });
  await expect(question).toContainText("O marcador que você fez nos seus documentos também é");
  await question.getByRole("button", { name: "Cancelar" }).click();
  await expect(question).toBeHidden();
  expect(await app.calls("clear_recent")).toEqual([]);

  await app.page.getByRole("button", { name: "Apagar o histórico de leitura" }).click();
  await question.getByRole("button", { name: "Apagar" }).click();
  await expect(app.page.locator(".toast-success")).toContainText("apagado");
  await app.page.keyboard.press("Escape");
  await expect(rows(app), "o que está na tela é da pessoa").toHaveCount(1);
  await expect(section(app)).toContainText("O Violeta não está lembrando este documento");
});

test("deixar de lembrar os documentos pergunta antes de levar os marcadores", async ({ app }) => {
  await app.launch({
    recent: [{ name: "contrato.pdf", folder: "C:\\Documentos", bookmarks: 2 }],
  });
  await expect(app.page.locator(".recent-row")).toHaveCount(1);
  await app.page.keyboard.press("Control+,");
  const remember = app.page.getByLabel("Lembrar os documentos abertos");
  const question = app.page.getByRole("dialog", { name: "Deixar de lembrar os documentos?" });
  await remember.click();
  await expect(question).toContainText("Os 2 marcadores que você fez nos seus documentos");
  await question.getByRole("button", { name: "Cancelar" }).click();
  await expect(remember, "sem a confirmação, tudo fica como estava").toBeChecked();
  expect(await app.calls("update_settings")).toEqual([]);

  await remember.click();
  await question.getByRole("button", { name: "Desligar" }).click();
  await expect(remember).not.toBeChecked();
  expect((await app.calls("update_settings")).map(({ args }) => args.changes)).toEqual([
    { privacy: { rememberDocuments: false } },
  ]);
});

test("os marcadores seguem os números de página do documento e o arquivo que encolheu", async ({
  app,
}) => {
  await app.launch({
    documents: [
      file({
        bytes: textPdf("Livro", 12, { pageLabels: "<< /Nums [0 << /S /r >> 4 << /S /D >>] >>" }),
        bookmarks: [
          { page: 3, name: "Prefácio" },
          { page: 40, name: "Anexo antigo" },
        ],
      }),
    ],
  });
  await openOutline(app);
  await expect(bookmark(app, "Prefácio, página iii")).toBeVisible();
  await bookmark(app, "Anexo antigo: o documento não tem mais a página 40").click();
  await expect(app.page.locator(".toast")).toContainText("O documento não tem mais a página 40.");
  await expect(pageField(app)).toHaveValue("i");
});

test("limpar os recentes avisa quando leva marcadores junto, e Cancelar não apaga nada", async ({
  app,
}) => {
  await app.launch({
    recent: [
      { name: "contrato.pdf", folder: "C:\\Documentos", bookmarks: 3 },
      { name: "edital.pdf", folder: "C:\\Documentos" },
    ],
  });
  const dialog = app.page.getByRole("dialog");
  await app.page.getByRole("button", { name: "Limpar a lista de recentes" }).click();
  await expect(dialog).toContainText("Os 3 marcadores que você fez nos seus documentos");
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await expect(app.page.locator(".recent-row")).toHaveCount(2);
  expect(await app.calls("clear_recent")).toEqual([]);

  const remove = (name: string) =>
    app.page.locator(".recent-row", { hasText: name }).getByRole("button", {
      name: "Tirar da lista",
    });
  await remove("edital.pdf").click();
  await expect(app.page.locator(".recent-row"), "sem marcador, não há o que perguntar").toHaveCount(
    1,
  );
  await remove("contrato.pdf").click();
  await expect(dialog).toContainText("Os 3 marcadores que você fez neste documento");
  await dialog.getByRole("button", { name: "Tirar da lista" }).click();
  await expect(app.page.locator(".recent-row")).toHaveCount(0);
});

test("em 720 px a lista cabe na barra lateral, com os botões da linha", async ({ app }) => {
  await app.page.setViewportSize({ width: 720, height: 700 });
  await app.launch({
    documents: [
      file({
        bookmarks: [{ page: 9, name: "Um nome comprido demais para caber numa linha da barra" }],
      }),
    ],
  });
  await app.page.keyboard.press("F4");
  await openOutline(app);
  await rows(app).first().hover();
  const fits = await rows(app)
    .first()
    .evaluate((row) => {
      const limit = row.closest(".sidebar-panel")?.getBoundingClientRect();
      const boxes = [...row.querySelectorAll("button")].map((node) => node.getBoundingClientRect());
      return {
        inside: boxes.every((box) => box.width > 0 && box.right <= (limit?.right ?? 0)),
        apart: boxes.every(
          (box, index) => index === 0 || box.left >= (boxes[index - 1]?.right ?? 0),
        ),
      };
    });
  expect(fits).toEqual({ inside: true, apart: true });
});

test("muitos marcadores rolam sozinhos e deixam metade da seção para o sumário", async ({
  app,
}) => {
  const pages = Array.from({ length: 40 }, (_, index) => index + 1);
  const bytes = textPdf("Livro", 40, {
    outline: pages.map((page) => ({ title: `Capítulo ${page}`, page })),
  });
  const bookmarks = pages.map((page) => ({ page, name: `Trecho ${page}` }));
  await app.launch({ documents: [file({ bytes, bookmarks })] });
  await openOutline(app);
  const tree = app.workspace.getByRole("tree", { name: "Sumário" });
  await expect(tree).toBeVisible();
  const panel = app.workspace.getByRole("tabpanel", { name: "Sumário" });
  const { whole, content, half } = await panel.evaluate((node) => ({
    whole: node.clientHeight,
    content: node.scrollHeight,
    half: node.querySelector(".outline-tree")?.clientHeight ?? 0,
  }));
  expect(content, "a seção não rola inteira").toBeLessThanOrEqual(whole);
  expect(half).toBeGreaterThan(whole * 0.4);
  await bookmark(app, "Trecho 40, página 40").click();
  await expect(pageField(app)).toHaveValue("40");
  await expect(tree.getByText("Capítulo 40", { exact: true })).toBeInViewport();
});
