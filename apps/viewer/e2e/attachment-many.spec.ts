import type { Attachment, AttachmentListing, ReportProgress, SavedReport } from "../src/ipc";
import { attachment, expect, type LaunchOptions, listing, test, type ViewerApp } from "./app";
import { textPdf } from "./pdf";

/** Uma lista em que os PDFs não estão juntos, nem na ordem do nome. */
const MIXED: Attachment[] = [
  attachment({ id: 1, name: "nota.xml" }),
  attachment({ id: 2, name: "contrato.pdf", kind: "pdf" }),
  attachment({ id: 3, name: "ata.pdf", kind: "pdf" }),
  attachment({ id: 4, name: "foto.png", kind: "image", imageType: "image/png" }),
  attachment({ id: 5, name: "laudo.pdf", kind: "pdf" }),
];

const CONTENTS = {
  2: { bytes: textPdf("Contrato", 1) },
  3: { bytes: textPdf("Ata", 1) },
  5: { bytes: textPdf("Laudo", 1) },
};

const REPORT: SavedReport = {
  path: "D:\\processo - relação dos anexos.csv",
  place: 7,
  listed: 5,
  unread: [],
  incomplete: false,
};

async function openPanel(
  app: ViewerApp,
  fields: Partial<AttachmentListing> = { attachments: MIXED },
  options: LaunchOptions = {},
) {
  await app.launch({
    documents: [
      { name: "processo.pdf", bytes: textPdf("Processo", 1), listing: listing(fields) },
      { name: "outro.pdf", bytes: textPdf("Outro", 1) },
    ],
    contents: CONTENTS,
    front: "processo.pdf",
    ...options,
  });
  await app.page.keyboard.press("Control+Shift+A");
  const panel = app.workspace.getByRole("complementary", { name: "Anexos" });
  await expect(panel).toBeInViewport();
  return panel;
}

type Panel = Awaited<ReturnType<typeof openPanel>>;

const more = (panel: Panel) => panel.getByRole("button", { name: "Mais opções dos anexos" });

async function choose(app: ViewerApp, panel: Panel, name: string): Promise<void> {
  await more(panel).click();
  await app.page.getByRole("menuitem", { name }).click();
}

const args = async (app: ViewerApp, command: string) =>
  (await app.calls(command)).map((call) => call.args);

const tell = (app: ViewerApp, progress: ReportProgress) =>
  app.emit("attachment-report-progress", progress);

test.describe("a relação dos anexos", () => {
  test("é de todos, ou da seleção, e o aviso leva à pasta", async ({ app }) => {
    const panel = await openPanel(app, undefined, {
      responses: { save_attachment_report: REPORT },
    });
    await choose(app, panel, "Salvar relação dos anexos…");
    const notice = app.page.locator(".toast-success");
    await expect(notice).toContainText("Relação de 5 anexos salva em D:\\processo");
    await notice.getByRole("button", { name: "Mostrar na pasta" }).click();
    await expect.poll(() => args(app, "show_saved")).toEqual([{ place: 7 }]);

    await panel.getByRole("checkbox", { name: "Selecionar foto.png" }).click();
    await panel.getByRole("checkbox", { name: "Selecionar ata.pdf" }).click();
    await choose(app, panel, "Salvar relação da seleção…");
    await expect
      .poll(() => args(app, "save_attachment_report"))
      .toEqual([
        { documentId: 1, attachmentIds: null },
        { documentId: 1, attachmentIds: [4, 3] },
      ]);
  });

  test("o que ficou sem resumo, e o que pode faltar, o aviso diz", async ({ app }) => {
    const partial = { ...REPORT, unread: ["cortado.zip"], incomplete: true };
    const panel = await openPanel(app, undefined, {
      responses: { save_attachment_report: partial },
    });
    await choose(app, panel, "Salvar relação dos anexos…");
    const notice = app.page.locator(".toast-warning");
    await expect(notice).toContainText("Sem SHA-256, com o motivo na relação: cortado.zip.");
    await expect(notice).toContainText("pode estar incompleta");
  });

  test("a que demora mostra o andamento e dá para cancelar pelo teclado", async ({ app }) => {
    const panel = await openPanel(app, undefined, {
      responses: { save_attachment_report: null },
      delays: { save_attachment_report: 2500 },
    });
    await choose(app, panel, "Salvar relação dos anexos…");
    await expect.poll(() => args(app, "save_attachment_report")).toHaveLength(1);
    const waiting = app.page.locator(".toast-progress");
    await expect(waiting, "enquanto se escolhe o lugar, não há o que esperar").toHaveCount(0);
    await more(panel).click();
    await expect(
      app.page.getByRole("menuitem", { name: "Salvar relação dos anexos…" }),
      "uma por vez",
    ).toBeDisabled();
    await app.page.keyboard.press("Escape");

    await tell(app, { documentId: 2, done: 9, total: 9 });
    await tell(app, { documentId: 1, done: 1, total: 5 });
    await expect(waiting).toContainText("1 de 5");
    await tell(app, { documentId: 1, done: 3, total: 5 });
    await expect(waiting).toContainText("3 de 5");
    const cancel = waiting.getByRole("button", { name: "Cancelar" });
    await expect
      .poll(async () => {
        await app.page.keyboard.press("F6");
        return cancel.evaluate((node) => node === document.activeElement);
      }, "o F6 passa pelos avisos")
      .toBe(true);
    await app.page.keyboard.press("Enter");
    await expect(waiting).toContainText("Cancelando");
    expect(await args(app, "stop_attachment_report")).toEqual([{ documentId: 1 }]);

    await expect(app.page.locator(".toast-info")).toContainText("nada foi salvo");
    await expect(waiting).toHaveCount(0);
    expect(
      await app.page.evaluate(() => document.activeElement !== document.body),
      "o foco não se perde com o aviso",
    ).toBe(true);
  });

  test("desistir no seletor não diz nada, e a falha é dita", async ({ app }) => {
    const panel = await openPanel(app, undefined, { responses: { save_attachment_report: null } });
    await choose(app, panel, "Salvar relação dos anexos…");
    await expect.poll(() => args(app, "save_attachment_report")).toHaveLength(1);
    await expect(app.page.locator(".toast")).toHaveCount(0);

    await app.page.evaluate(() => window.breakRust("save_attachment_report", "file_in_use"));
    await choose(app, panel, "Salvar relação dos anexos…");
    await expect(app.page.locator(".toast-error")).toContainText("em uso por outro programa");
  });
});

test.describe("os PDFs em abas", () => {
  test("abrem ao lado do documento, na ordem da lista, com o primeiro à frente", async ({
    app,
  }) => {
    const panel = await openPanel(app);
    await choose(app, panel, "Abrir os PDFs em abas");
    await expect(app.page.locator(".toast-success")).toContainText("3 PDFs abertos em abas");
    await expect(app.page.getByRole("tab")).toHaveText([
      /processo\.pdf/,
      /contrato\.pdf/,
      /ata\.pdf/,
      /laudo\.pdf/,
      /outro\.pdf/,
    ]);
    await expect(app.tab("contrato.pdf")).toHaveAttribute("aria-selected", "true");
  });

  test("com seleção, só os dela; e, sem nenhum PDF nela, não há o que abrir", async ({ app }) => {
    const panel = await openPanel(app);
    await panel.getByRole("checkbox", { name: "Selecionar foto.png" }).click();
    await more(panel).click();
    const item = app.page.getByRole("menuitem", { name: "Abrir os PDFs da seleção em abas" });
    await expect(item).toBeDisabled();
    await app.page.keyboard.press("Escape");
    await panel.getByRole("checkbox", { name: "Selecionar laudo.pdf" }).click();
    await more(panel).click();
    await item.click();
    await expect
      .poll(() => args(app, "open_attachment_as_document"))
      .toEqual([{ documentId: 1, attachmentId: 5 }]);
    await expect(app.tab("laudo.pdf")).toHaveAttribute("aria-selected", "true");
  });

  test("o que não coube e o que não é PDF não impedem os outros, e o motivo é dito", async ({
    app,
  }) => {
    const panel = await openPanel(app, undefined, {
      contents: {
        2: { failure: "too_much_open" },
        3: { bytes: textPdf("Ata", 1) },
        5: { failure: "not_a_pdf" },
      },
    });
    await choose(app, panel, "Abrir os PDFs em abas");
    await expect(app.page.locator(".toast-success")).toContainText("1 de 3 PDFs abertos em abas");
    await app.page
      .locator(".toast-error", { hasText: "2 arquivos não puderam ser abertos." })
      .getByRole("button", { name: "Ver quais" })
      .click();
    const reasons = app.page.getByRole("dialog", { name: "Arquivos que não abriram" });
    await expect(reasons.getByRole("listitem")).toContainText([
      /contrato\.pdf.*já ocupam quase todos os 2 GB/s,
      /laudo\.pdf.*não é um PDF/s,
    ]);
  });

  test("muitos de uma vez, só depois de a pessoa confirmar", async ({ app }) => {
    const many = Array.from({ length: 16 }, (_, index) =>
      attachment({ id: index + 1, name: `parte ${index + 1}.pdf`, kind: "pdf" }),
    );
    const panel = await openPanel(app, { attachments: many });
    await choose(app, panel, "Abrir os PDFs em abas");
    const question = app.page.getByRole("alertdialog", { name: "Abrir 16 PDFs em abas?" });
    await expect(question.getByRole("button", { name: "Cancelar" })).toBeFocused();
    await app.page.keyboard.press("Enter");
    await expect(question).toBeHidden();
    expect(await app.calls("open_attachment_as_document")).toEqual([]);
  });
});

for (const width of [1360, 720]) {
  test(`no cabeçalho do painel, a contagem não some debaixo dos botões em ${width} px`, async ({
    app,
  }) => {
    await app.page.setViewportSize({ width, height: 700 });
    const attachments = Array.from({ length: 120 }, (_, index) =>
      attachment({ id: index + 1, name: `nota ${index + 1}.xml` }),
    );
    const panel = await openPanel(app, { attachments });
    await panel.getByRole("checkbox", { name: "Selecionar nota 2.xml" }).click();
    const [count, save, close] = await Promise.all(
      [
        panel.locator(".drawer-count"),
        panel.getByRole("button", { name: "Salvar seleção" }),
        panel.getByRole("button", { name: "Fechar painel" }),
      ].map((part) => part.boundingBox()),
    );
    expect(count && save && save.x - (count.x + count.width)).toBeGreaterThanOrEqual(0);
    expect(close && close.x + close.width).toBeLessThanOrEqual(width);
    await expect(more(panel)).toBeInViewport();
  });
}
