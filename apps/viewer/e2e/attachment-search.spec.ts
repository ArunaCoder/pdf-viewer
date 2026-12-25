import type { Attachment, DocumentBlock, DocumentPreview } from "../src/ipc";
import {
  attachment,
  expect,
  type FakeContent,
  type LaunchOptions,
  listing,
  test,
  type ViewerApp,
} from "./app";
import { buildPdf, textPdf } from "./pdf";
import { pageField } from "./view";

function paragraph(text: string): DocumentBlock {
  return {
    type: "paragraph",
    role: { kind: "body" },
    marker: null,
    align: "start",
    inlines: [{ type: "text", text, marks: [] }],
  };
}

function officeDocument(texts: string[], notes: Partial<DocumentPreview["notes"]> = {}) {
  return {
    format: "docx",
    headers: [],
    blocks: texts.map(paragraph),
    footers: [],
    footnotes: [],
    images: [],
    notes: { hasMacros: false, trackedChanges: false, omitted: [], truncated: false, ...notes },
  } satisfies DocumentPreview;
}

const CONTRACT = buildPdf({
  pages: [
    { lines: ["Contrato de financiamento."] },
    { lines: ["O limite global é de 16%.", "O limite anual é menor."] },
    { lines: ["Nenhum limite se aplica à operação."] },
  ],
});

/** Um anexo de cada tipo que a busca lê; "limite" está em todos, menos no HTML. */
const READABLE: Array<[Attachment, FakeContent]> = [
  [
    attachment({ id: 1, name: "edital.txt", mimeType: "text/plain" }),
    { bytes: Buffer.from("Edital de licitação\nLimite de propostas: três.\n", "latin1") },
  ],
  [
    attachment({ id: 2, name: "minuta.docx", mimeType: null, kind: "document" }),
    { document: officeDocument(["Do objeto", "O prazo-limite é de 60 dias.", "Sem limite."]) },
  ],
  [attachment({ id: 3, name: "contrato.pdf", kind: "pdf" }), { bytes: CONTRACT }],
  [
    attachment({ id: 4, name: "nota.xml" }),
    { bytes: Buffer.from("<nota><obs>Dentro do limite.</obs></nota>") },
  ],
  [
    attachment({ id: 5, name: "aviso.html", mimeType: "text/html" }),
    { bytes: Buffer.from("<html><body><p>Sem t&eacute;rmino previsto.</p></body></html>") },
  ],
];

/** Os que ela não lê, cada um por um motivo. */
const UNREADABLE: Array<[Attachment, FakeContent]> = [
  [attachment({ id: 6, name: "foto.png", kind: "image", imageType: "image/png" }), {}],
  [attachment({ id: 7, name: "planilha.xlsx", kind: "other" }), {}],
  [
    attachment({ id: 8, name: "digitalizado.pdf", kind: "pdf" }),
    { bytes: buildPdf({ pages: [{ photo: true }] }) },
  ],
  [
    attachment({ id: 9, name: "sigiloso.pdf", kind: "pdf" }),
    { bytes: textPdf("Sigiloso", 1, { password: "segredo" }) },
  ],
  [
    attachment({ id: 10, name: "estragado.pdf", kind: "pdf" }),
    { bytes: Buffer.from("isto não é um PDF") },
  ],
  [attachment({ id: 11, name: "enorme.txt" }), { failure: "attachment_too_large" }],
];

async function openPanel(
  app: ViewerApp,
  attachments: Array<[Attachment, FakeContent]>,
  options: LaunchOptions = {},
) {
  await app.launch({
    documents: [
      {
        name: "processo.pdf",
        bytes: textPdf("Processo", 1),
        listing: listing({ attachments: attachments.map(([one]) => one) }),
      },
    ],
    contents: Object.fromEntries(attachments.map(([{ id }, content]) => [id, content])),
    ...options,
  });
  await app.page.keyboard.press("Control+Shift+A");
  await expect(panelOf(app)).toBeInViewport();
}

const panelOf = (app: ViewerApp) =>
  app.workspace.getByRole("complementary", { name: "Anexos", exact: true });
const field = (app: ViewerApp) => panelOf(app).getByRole("searchbox");
const inContent = (app: ViewerApp) =>
  panelOf(app).getByRole("checkbox", { name: "Buscar também no conteúdo" });
const progress = (app: ViewerApp) => panelOf(app).locator(".attachment-progress p > span").first();
const names = (app: ViewerApp) => panelOf(app).locator(".attachment-name");
const row = (app: ViewerApp, name: string) =>
  panelOf(app).locator(".attachment", { hasText: name });
const leftover = (app: ViewerApp, title: string | RegExp) =>
  panelOf(app).getByRole("group").filter({ hasText: title });
/** O que o painel diz a quem não vê a tela. */
const spoken = (app: ViewerApp) => app.workspace.locator("p.visually-hidden[role=status]");

async function search(app: ViewerApp, query: string): Promise<void> {
  await inContent(app).check();
  await field(app).fill(query);
}

async function chooseOption(app: ViewerApp, name: string): Promise<void> {
  await panelOf(app)
    .getByRole("button", { name: /^Opções de busca/ })
    .click();
  await app.page.getByRole("menu").getByText(name, { exact: true }).click();
}

/** O texto pintado como a ocorrência atual, e onde ela está na janela da prévia. */
const painted = (app: ViewerApp) =>
  app.page.evaluate(() => {
    const [current] = CSS.highlights.get("preview-match-current") ?? [];
    if (!(current instanceof Range)) return null;
    const box = current.getBoundingClientRect();
    const stage = document.querySelector(".preview-stage")?.getBoundingClientRect();
    return {
      text: current.toString(),
      others: CSS.highlights.get("preview-match")?.size ?? 0,
      inView: stage !== undefined && box.top >= stage.top && box.bottom <= stage.bottom,
    };
  });

test("a busca diz em quais anexos o texto está, quantas vezes, e mostra o trecho", async ({
  app,
}) => {
  await openPanel(app, READABLE);
  await search(app, "limite");
  await expect(progress(app)).toHaveText("7 ocorrências no conteúdo, em 4 dos 5 anexos.");
  await expect(names(app)).toHaveText(["edital.txt", "minuta.docx", "contrato.pdf", "nota.xml"]);
  await expect(row(app, "edital.txt")).toContainText("1 ocorrência");
  await expect(row(app, "edital.txt").locator("mark")).toHaveText("Limite");
  await expect(row(app, "minuta.docx").locator(".find-excerpt")).toContainText(
    "O prazo-limite é de 60 dias.",
  );
  await expect(row(app, "contrato.pdf").locator(".attachment-hit")).toHaveText(
    "3 ocorrências, a primeira na página  · p. 2",
  );
  await expect(row(app, "contrato.pdf").locator(".find-excerpt")).toContainText(
    "limite global é de 16%",
  );
  await expect(row(app, "nota.xml").locator("mark")).toHaveText("limite");
  await expect(leftover(app, "não foram buscados")).toHaveCount(0);
});

test("o que não foi buscado aparece como não buscado, com o motivo de cada um", async ({ app }) => {
  await openPanel(app, [...READABLE, ...UNREADABLE]);
  await search(app, "limite");
  await expect(progress(app)).toHaveText(
    "7 ocorrências no conteúdo, em 4 dos 11 anexos. 6 não foram buscados.",
  );
  const left = leftover(app, "6 anexos não foram buscados");
  await expect(left.locator("ul > li:has(> p)")).toHaveText([
    /^Imagem: o Violeta não lê o texto de imagensfoto\.png$/,
    /^Tipo de arquivo em que o Violeta não buscaplanilha\.xlsx$/,
    /^Sem texto: em branco ou digitalizadodigitalizado\.pdf$/,
    /^Com senhasigiloso\.pdf$/,
    /^Danificado: o conteúdo não pôde ser lidoestragado\.pdf$/,
    /^Grande demais para a buscaenorme\.txt$/,
  ]);
});

test("“não aparece em nenhum” só se diz quando todos foram lidos por inteiro", async ({ app }) => {
  await openPanel(app, READABLE);
  await search(app, "inexistente");
  await expect(progress(app)).toHaveText("Não aparece no conteúdo de nenhum dos 5 anexos.");
  await expect(names(app)).toHaveCount(0);
  await expect(panelOf(app).getByText("Nenhum anexo com esse filtro.")).toBeHidden();
});

test("com um anexo por buscar, ou buscado em parte, a resposta diz o que falta", async ({
  app,
}) => {
  const [first, second, ...rest] = READABLE;
  if (!first || !second) throw new Error("faltam anexos no cenário");
  await openPanel(app, [
    [first[0], { ...first[1], damaged: true }],
    [
      second[0],
      {
        document: officeDocument(["Do objeto"], {
          omitted: [{ kind: "comment", count: 2 }],
        }),
      },
    ],
    ...rest,
    ...UNREADABLE.slice(0, 1),
  ]);
  await search(app, "inexistente");
  await expect(progress(app)).toHaveText(
    "Não aparece nos 5 anexos buscados. 1 não foi buscado, e 2 só em parte.",
  );
  const partial = leftover(app, "2 anexos foram buscados só em parte");
  await partial.locator("summary").click();
  await expect(partial.locator("li")).toHaveText([
    "edital.txtdanificado: só uma parte foi recuperada",
    "minuta.docxnão foram lidos: comentários",
  ]);
});

test("a lista de anexos que veio pela metade não deixa dizer que não há em nenhum", async ({
  app,
}) => {
  await openPanel(app, READABLE, {
    documents: [
      {
        name: "processo.pdf",
        bytes: textPdf("Processo", 1),
        listing: listing({ attachments: READABLE.map(([one]) => one), incomplete: true }),
      },
    ],
  });
  await search(app, "inexistente");
  await expect(progress(app)).toHaveText(
    "Não aparece nos 5 anexos buscados. Pode haver anexos que não estão na lista.",
  );
});

test("a mesma palavra dá a mesma contagem aqui e na busca no documento", async ({ app }) => {
  const bytes = buildPdf({
    pages: [
      { lines: ["Ação e acao, AÇÃO; a reação não conta como palavra.", "A licita-", "ção foi."] },
      {
        lines: ["Operação de crédito", "e operação  de   crédito.", "50% (cinquenta) R$ 1.000,00"],
      },
    ],
  });
  const files = [3, 4, 5].map((id): [Attachment, FakeContent] => [
    attachment({ id, name: `parecer ${id}.pdf`, kind: "pdf" }),
    { bytes },
  ]);
  await openPanel(app, files);
  await inContent(app).check();
  await panelOf(app).getByRole("button", { name: "parecer 3.pdf", exact: true }).click();
  await app.waitForPage();
  const inDocument = app.page.getByRole("searchbox", { name: "Buscar no documento" });
  await app.page.getByRole("button", { name: "Lista de ocorrências" }).click();

  const queries = ["acao", "licitação", "operação de crédito", "1.000,00"];
  const countBoth = async (query: string) => {
    await app.tab("processo.pdf").click();
    await field(app).fill("");
    await field(app).fill(query);
    await expect(spoken(app)).toContainText(`“${query}”`);
    const text = await row(app, "parecer 3.pdf").locator(".attachment-hit").textContent();
    await app.tab("parecer 3.pdf").click();
    // A contagem da busca anterior sai da tela antes de se ler a desta.
    const summary = app.workspace.locator(".find-summary");
    await inDocument.fill("inexistente");
    await expect(app.page.locator(".search-count")).toHaveText("0");
    await inDocument.fill(query);
    await expect(summary).toHaveText(/^\d+ ocorrências? em/);
    const total = await summary.textContent();
    return { inAttachment: text?.split(" ")[0], inDocument: total?.split(" ")[0] };
  };
  for (const query of queries) {
    const counts = await countBoth(query);
    expect(counts.inAttachment, `a contagem de “${query}”`).toBe(counts.inDocument);
  }
  await app.page.getByRole("button", { name: "Opções de busca" }).first().click();
  await app.page.getByRole("menu").getByText("Palavras inteiras", { exact: true }).click();
  await app.tab("processo.pdf").click();
  await chooseOption(app, "Palavras inteiras");
  const whole = await countBoth("ação");
  expect(whole.inAttachment, "a contagem de palavras inteiras").toBe(whole.inDocument);
  expect(whole.inAttachment, "“reação” não é a palavra inteira").toBe("3");
});

test("digitar outra coisa abandona a busca anterior, e o que já se leu serve à nova", async ({
  app,
}) => {
  const files = READABLE.map(([one, content]): [Attachment, FakeContent] => [
    one,
    { ...content, delay: 400 },
  ]);
  await openPanel(app, files);
  await search(app, "limite");
  await expect(progress(app)).toHaveText(/^Buscando no conteúdo: [1-4] de 5 anexos\./);
  await field(app).fill("previsto");
  await expect(progress(app)).toHaveText("1 ocorrência no conteúdo, em 1 dos 5 anexos.");
  await expect(names(app)).toHaveText(["aviso.html"]);
  const read = [
    ...(await app.calls("searchable_bytes")),
    ...(await app.calls("searchable_document")),
  ].map(({ args }) => args.attachmentId);
  expect(read.toSorted(), "nenhum anexo foi lido duas vezes").toEqual([1, 2, 3, 4, 5]);
});

test("a pessoa para a busca e continua de onde ela parou", async ({ app }) => {
  const [first, second, third] = READABLE;
  if (!first || !second || !third) throw new Error("faltam anexos no cenário");
  await openPanel(app, [first, [second[0], { ...second[1], delay: 1500 }], third]);
  await search(app, "limite");
  await expect(progress(app)).toHaveText(
    "Buscando no conteúdo: 1 de 3 anexos. 1 ocorrência até agora.",
  );
  await expect(panelOf(app).locator(".attachment-reading")).toHaveText("Lendo minuta.docx");
  await panelOf(app).getByRole("button", { name: "Parar" }).click();
  await expect(progress(app)).toHaveText(
    "1 ocorrência no conteúdo, em 1 dos 3 anexos. 2 não foram buscados.",
  );
  await expect(leftover(app, "2 anexos não foram buscados")).toContainText(
    "A busca parou antes dele",
  );
  await panelOf(app).getByRole("button", { name: "Continuar a busca" }).click();
  await expect(progress(app)).toHaveText("6 ocorrências no conteúdo, em 3 dos 3 anexos.");
  await expect(panelOf(app).getByRole("button", { name: "Continuar a busca" })).toBeHidden();
});

test("o anexo que passa do tempo não prende os outros, e pode ser tentado de novo", async ({
  app,
}) => {
  await app.page.clock.install();
  const [first, second, third] = READABLE;
  if (!first || !second || !third) throw new Error("faltam anexos no cenário");
  await openPanel(app, [[first[0], { ...first[1], delay: 200_000 }], second, third]);
  await search(app, "limite");
  // A demora do anexo conta de quando ele é pedido; antes disso o relógio não pode saltar.
  const asked = async (): Promise<number> =>
    (await app.calls("searchable_bytes")).filter(({ args }) => args.attachmentId === 1).length;
  await expect.poll(asked).toBe(1);
  await app.page.clock.fastForward(121_000);
  await expect(progress(app)).toHaveText(
    "5 ocorrências no conteúdo, em 2 dos 3 anexos. 1 não foi buscado.",
  );
  await expect(leftover(app, "1 anexo não foi buscado")).toContainText(
    "O tempo da busca acabou antes dele",
  );
  await panelOf(app).getByRole("button", { name: "Continuar a busca" }).click();
  await expect.poll(asked).toBe(2);
  await app.page.clock.fastForward(201_000);
  await expect(progress(app), "na segunda vez, a espera é maior").toHaveText(
    "6 ocorrências no conteúdo, em 3 dos 3 anexos.",
  );
});

test("o limite do que se extrai de uma vez é dito, e a busca pode continuar", async ({ app }) => {
  const [first, second, third] = READABLE;
  if (!first || !second || !third) throw new Error("faltam anexos no cenário");
  await openPanel(app, [first, [second[0], { failure: "search_budget_spent" }], third]);
  await search(app, "limite");
  await expect(leftover(app, "1 anexo não foi buscado")).toContainText(
    "A busca chegou ao limite do que lê de uma vez",
  );
  const spent = await app.calls("searchable_document");
  await panelOf(app).getByRole("button", { name: "Continuar a busca" }).click();
  await expect.poll(async () => (await app.calls("searchable_document")).length).toBe(2);
  const [again] = (await app.calls("searchable_document")).slice(-1);
  expect(again?.args.search, "a conta recomeça").not.toBe(spent[0]?.args.search);
});

test("sem a caixa marcada o campo é só o filtro, e quando ele não acha nada oferece o conteúdo", async ({
  app,
}) => {
  await openPanel(app, READABLE);
  await panelOf(app).getByRole("searchbox", { name: "Filtrar anexos" }).fill("global");
  await expect(panelOf(app).getByText("Nenhum anexo com esse filtro.")).toBeVisible();
  // O Enter busca na hora, sem a espera de quem ainda digita.
  await field(app).press("Enter");
  expect(await app.calls("searchable_bytes"), "nada foi lido sem a pessoa pedir").toEqual([]);
  await panelOf(app).getByRole("button", { name: "Buscar também no conteúdo" }).click();
  await expect(panelOf(app).getByRole("searchbox", { name: "Buscar nos anexos" })).toBeFocused();
  await expect(names(app)).toHaveText(["contrato.pdf"]);

  await inContent(app).uncheck();
  await expect(panelOf(app).getByText("Nenhum anexo com esse filtro.")).toBeVisible();
  await expect(panelOf(app).locator(".attachment-progress")).toBeHidden();
});

test("o anexo achado só pelo nome continua na lista, e diz que é pelo nome", async ({ app }) => {
  await openPanel(app, READABLE);
  await search(app, "edital");
  await expect(names(app)).toHaveText(["edital.txt"]);
  await field(app).fill("minuta");
  await expect(row(app, "minuta.docx")).toContainText("Só no nome ou nos dados do anexo");
});

test("a prévia de texto abre na ocorrência, destacada, e o F3 anda por elas", async ({ app }) => {
  const long = [
    ...Array.from({ length: 300 }, (_, index) => `Linha ${index + 1} do edital.`),
    "O limite é de três propostas.",
    ...Array.from({ length: 300 }, (_, index) => `Linha ${index + 301} do edital.`),
    "Fim: nenhum outro limite.",
  ].join("\n");
  const [first, ...rest] = READABLE;
  if (!first) throw new Error("faltam anexos no cenário");
  await openPanel(app, [[first[0], { bytes: Buffer.from(long) }], ...rest]);
  await search(app, "limite");
  await expect(row(app, "edital.txt")).toContainText("2 ocorrências");
  await panelOf(app).getByRole("button", { name: "edital.txt", exact: true }).click();
  const dialog = app.page.getByRole("dialog");
  const bar = dialog.getByRole("group", { name: "Ocorrências" });
  await expect(bar.getByRole("status")).toContainText("1 de 2");
  await expect(bar.getByRole("status"), "o leitor de tela ouve o trecho").toContainText(
    "O limite é de três propostas.",
  );
  await expect.poll(() => painted(app)).toEqual({ text: "limite", others: 1, inView: true });

  await app.page.keyboard.press("F3");
  await expect(bar.getByRole("status")).toContainText("2 de 2");
  await expect.poll(() => painted(app)).toEqual({ text: "limite", others: 1, inView: true });
  await app.page.keyboard.press("F3");
  await expect(bar.getByRole("status"), "depois da última vem a primeira").toContainText("1 de 2");
  await app.page.keyboard.press("Shift+F3");
  await expect(bar.getByRole("status")).toContainText("2 de 2");

  await app.page.keyboard.press("Escape");
  // O diálogo some da tela antes de sair do documento, que é quando a pintura é desfeita.
  await expect(app.page.locator(".preview-stage")).toHaveCount(0);
  expect(await painted(app), "fechada a prévia, nada fica pintado").toBeNull();
  await expect(
    panelOf(app).getByRole("button", { name: "edital.txt", exact: true }),
    "o foco volta ao anexo de onde a pessoa saiu",
  ).toBeFocused();
});

test("de um texto enorme, a prévia mostra o trecho em volta de cada ocorrência", async ({
  app,
}) => {
  const filler = "Linha comum do arquivo.\n".repeat(30_000);
  const [first, ...rest] = READABLE;
  if (!first) throw new Error("faltam anexos no cenário");
  const bytes = Buffer.from(`${filler}O limite um.\n${filler}O limite dois.\n`);
  await openPanel(app, [[first[0], { bytes }], ...rest]);
  await search(app, "limite");
  await expect(row(app, "edital.txt")).toContainText("2 ocorrências");
  await panelOf(app).getByRole("button", { name: "edital.txt", exact: true }).click();
  const dialog = app.page.getByRole("dialog");
  const counter = dialog.getByRole("group", { name: "Ocorrências" }).getByRole("status");
  await expect(counter).toHaveText(/^1 de 2:.*O limite um\./);
  await expect(dialog.getByText("Só aparece aqui o trecho do texto")).toBeVisible();
  await expect.poll(() => painted(app)).toEqual({ text: "limite", others: 0, inView: true });
  await app.page.keyboard.press("F3");
  await expect(counter).toHaveText(/^2 de 2:.*O limite dois\./);
  await expect.poll(() => painted(app)).toEqual({ text: "limite", others: 0, inView: true });
  const shown = await dialog.locator(".preview-text").evaluate((pre) => pre.textContent?.length);
  expect(shown, "o texto inteiro travaria a tela").toBeLessThanOrEqual(400_000);
});

test("a prévia de documento abre na ocorrência, com o texto partido em pedaços", async ({
  app,
}) => {
  const document = officeDocument([
    ...Array.from({ length: 80 }, (_, index) => `Cláusula ${index + 1}.`),
  ]);
  document.blocks.push({
    type: "paragraph",
    role: { kind: "body" },
    marker: null,
    align: "start",
    inlines: [
      { type: "text", text: "O prazo-li", marks: ["bold"] },
      { type: "text", text: "mite acabou.", marks: [] },
    ],
  });
  const [first, second, third] = READABLE;
  if (!first || !second || !third) throw new Error("faltam anexos no cenário");
  await openPanel(app, [first, [second[0], { document }], third]);
  await search(app, "limite");
  await expect(row(app, "minuta.docx")).toContainText("1 ocorrência");
  await panelOf(app).getByRole("button", { name: "minuta.docx", exact: true }).click();
  await expect(
    app.page.getByRole("group", { name: "Ocorrências" }).getByRole("status"),
  ).toContainText("1 de 1");
  await expect.poll(() => painted(app)).toEqual({ text: "limite", others: 0, inView: true });
});

test("o PDF abre em aba com a busca feita, na primeira ocorrência", async ({ app }) => {
  await openPanel(app, READABLE);
  await search(app, "LIMITE");
  await expect(row(app, "contrato.pdf")).toContainText("3 ocorrências");
  await panelOf(app).getByRole("button", { name: "contrato.pdf", exact: true }).click();
  await app.waitForPage();
  const inDocument = app.page.getByRole("searchbox", { name: "Buscar no documento" });
  await expect(inDocument).toHaveValue("LIMITE");
  await expect(app.page.locator(".search-count")).toHaveText("1 de 3");
  await expect(pageField(app)).toHaveValue("2");
  await expect(app.workspace.locator(".highlight.selected")).toBeInViewport();

  // De novo, com a aba já aberta e noutra página.
  await app.page.keyboard.press("Control+End");
  await expect(pageField(app)).toHaveValue("3");
  await app.tab("processo.pdf").click();
  await field(app).fill("limite");
  await expect(progress(app)).toHaveText(/^7 ocorrências/);
  await panelOf(app).getByRole("button", { name: "contrato.pdf", exact: true }).click();
  await expect(app.page.locator(".search-count")).toHaveText("1 de 3");
  await expect(pageField(app)).toHaveValue("2");
});

test("sem busca, o anexo PDF abre em aba sem nada procurado", async ({ app }) => {
  await openPanel(app, READABLE);
  await panelOf(app).getByRole("button", { name: "contrato.pdf", exact: true }).click();
  await app.waitForPage();
  await expect(app.page.getByRole("searchbox", { name: "Buscar no documento" })).toHaveValue("");
});

test("só com o teclado: procura, chega ao resultado e abre", async ({ app }) => {
  await openPanel(app, READABLE);
  const { keyboard } = app.page;
  await field(app).focus();
  await keyboard.type("prazo-limite");
  await inContent(app).focus();
  await keyboard.press("Space");
  await expect(progress(app)).toHaveText("1 ocorrência no conteúdo, em 1 dos 5 anexos.");
  await field(app).focus();
  await keyboard.press("ArrowDown");
  await expect(
    panelOf(app).getByRole("button", { name: "minuta.docx", exact: true }),
  ).toBeFocused();
  await keyboard.press("Enter");
  await expect(
    app.page.getByRole("group", { name: "Ocorrências" }).getByRole("status"),
  ).toContainText("1 de 1");
});

test("os resultados chegam sem tirar o foco de onde a pessoa está", async ({ app }) => {
  const files = READABLE.map(([one, content], index): [Attachment, FakeContent] => [
    one,
    index === 0 ? content : { ...content, delay: 300 },
  ]);
  await openPanel(app, files);
  await search(app, "limite");
  const first = panelOf(app).getByRole("button", { name: "edital.txt", exact: true });
  await first.focus();
  await expect(progress(app)).toHaveText(/^7 ocorrências/);
  await expect(first).toBeFocused();
});

test("o leitor de tela ouve o resultado uma vez, e não cada passo", async ({ app }) => {
  const files = READABLE.map(([one, content]): [Attachment, FakeContent] => [
    one,
    { ...content, delay: 150 },
  ]);
  await openPanel(app, files);
  await app.page.evaluate(() => {
    const heard: string[] = [];
    Object.assign(window, { heard });
    for (const region of document.querySelectorAll(".workspace.active [role=status]")) {
      new MutationObserver(() => heard.push(region.textContent ?? "")).observe(region, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    }
  });
  await search(app, "limite");
  await expect(progress(app)).toHaveText(/^7 ocorrências/);
  const heard = await app.page.evaluate(() => (window as unknown as { heard: string[] }).heard);
  expect(heard.filter((text) => text !== "")).toEqual([
    "Busca por “limite”: 7 ocorrências no conteúdo, em 4 dos 5 anexos.",
  ]);
  await expect(spoken(app)).toHaveText(/^Busca por “limite”/);
});

test("nada do que se procurou ou se achou vai para o log", async ({ app }) => {
  await openPanel(app, [...READABLE, ...UNREADABLE]);
  await search(app, "limite");
  await expect(progress(app)).toHaveText(/^7 ocorrências/);
  const logged = JSON.stringify(await app.calls("plugin:log|log"));
  for (const secret of ["limite", "edital", "contrato", "sigiloso", "segredo"]) {
    expect(logged, `o log não pode citar “${secret}”`).not.toContain(secret);
  }
});

for (const width of [1360, 720]) {
  for (const colorScheme of ["dark", "light"] as const) {
    test(`os resultados cabem no painel, em ${width} px (${colorScheme})`, async ({ app }) => {
      await app.page.setViewportSize({ width, height: 700 });
      await app.page.emulateMedia({ colorScheme });
      const long: [Attachment, FakeContent] = [
        attachment({
          id: 12,
          name: `${"relatório de prestação de contas ".repeat(5)}.txt`,
          folder: ["Uma pasta de nome bem comprido", "Com outra dentro dela"],
        }),
        { bytes: Buffer.from(`${"palavras antes ".repeat(20)}limite ${"e depois ".repeat(40)}`) },
      ];
      await openPanel(app, [...READABLE, ...UNREADABLE, long]);
      await search(app, "limite");
      await expect(progress(app)).toHaveText(/^8 ocorrências/);
      const overflow = await panelOf(app).evaluate((drawer) => {
        const boxOf = (node: Element) => node.getBoundingClientRect();
        const areas = [
          ...drawer.querySelectorAll(
            ".attachment, .attachment-folder, .attachment-tools, .attachment-progress, .attachment-leftover:not([hidden])",
          ),
        ];
        const outside = areas.flatMap((area) =>
          [...area.querySelectorAll("*")]
            .filter((node) => !node.closest("svg") && !node.classList.contains("visually-hidden"))
            .filter((node) => getComputedStyle(node).visibility !== "hidden")
            .filter((node) => {
              const [inner, outer] = [boxOf(node), boxOf(area)];
              return inner.right > outer.right + 1 || inner.bottom > outer.bottom + 1;
            })
            .map((node) => node.className),
        );
        const rows = [...drawer.querySelectorAll(".attachment, .attachment-folder")];
        const stacked = rows.slice(1).filter((one, index) => {
          const above = rows[index];
          return above !== undefined && boxOf(one).top < boxOf(above).bottom;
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
}
