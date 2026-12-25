import type { Locator } from "@playwright/test";
import { getDocument, type PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";

import {
  annotationsIn,
  editors,
  pickTool,
  selectLine,
  sentBytes,
  titlePoint,
  unsavedMark,
} from "./annotating";
import { expect, type LaunchOptions, test, type ViewerApp } from "./app";
import { buildPdf, type PdfSpec, type Rect, textPdf } from "./pdf";
import { pageAt } from "./view";

const FIELD: Rect = { x: 60, y: 500, width: 220, height: 24 };
/** As páginas chamam-se i, ii, 1, 2, 3. */
const OWN_NUMBERS = "<< /Nums [0 << /S /r >> 2 << /S /D >>] >>";
/** Tudo permitido, menos usar as páginas em outro arquivo; e tudo, menos imprimir. */
const NO_ASSEMBLY = -4 - 0x400;
const NO_PRINTING = -4 - 0x4;

const dialog = (app: ViewerApp) => app.page.locator("dialog[open]").last();
const doc = (name: string, bytes: Buffer) => ({ name, bytes });

/** O arquivo que o webview mandou gravar, aberto de novo. */
async function savedFile(
  app: ViewerApp,
  password?: string,
): Promise<{ headers: unknown; pdf: PDFDocumentProxy }> {
  await expect.poll(() => app.calls("save_new_file")).toHaveLength(1);
  const [call] = await app.calls("save_new_file");
  const data = new Uint8Array(Buffer.from(call?.body ?? "", "base64"));
  const pdf = await getDocument({ data, ...(password ? { password } : {}) }).promise;
  return { headers: call?.headers, pdf };
}

/** A primeira linha de cada página. */
async function firstLines(pdf: PDFDocumentProxy): Promise<string[]> {
  const lines: string[] = [];
  for (let number = 1; number <= pdf.numPages; number += 1) {
    const { items } = await (await pdf.getPage(number)).getTextContent();
    const first = items[0];
    lines.push(first && "str" in first ? first.str : "");
  }
  return lines;
}

test.describe("extrair páginas", () => {
  async function openDialog(app: ViewerApp, name: string, spec: PdfSpec): Promise<Locator> {
    await app.launch({ documents: [doc(name, buildPdf(spec))] });
    await app.page.keyboard.press("Control+Shift+E");
    await expect(dialog(app)).toBeVisible();
    return dialog(app);
  }
  const pages = (count: number): PdfSpec["pages"] =>
    Array.from({ length: count }, (_, index) => ({ lines: [`página ${index + 1}`] }));

  test("as páginas selecionadas nas miniaturas vão pela posição, mesmo com números repetidos", async ({
    app,
  }) => {
    const twice = "<< /Nums [0 << /S /D >> 2 << /S /D >>] >>";
    const bytes = buildPdf({ pages: pages(5), pageLabels: twice });
    await app.launch({ documents: [doc("livro.pdf", bytes)] });
    const thumb = (page: number) => app.workspace.locator(`.thumb[data-page="${page}"]`);
    await expect(thumb(4).locator(".thumb-label")).toHaveText("2");
    await thumb(3).click({ modifiers: ["ControlOrMeta"] });
    await thumb(4).click({ modifiers: ["ControlOrMeta"] });
    await app.workspace.getByRole("button", { name: "Extrair as páginas selecionadas" }).click();
    const box = dialog(app);
    const option = box.getByRole("radio", { name: "Páginas selecionadas (1-2)" });
    await expect(option).toBeChecked();
    await expect(option).toBeFocused();
    await expect(box.locator(".form-summary")).toHaveText(
      "O arquivo novo terá 2 páginas: da 3ª à 4ª do original.",
    );
    await box.getByRole("button", { name: "Extrair" }).click();
    expect(await firstLines((await savedFile(app)).pdf)).toEqual(["página 3", "página 4"]);
  });

  test("com as miniaturas fora de vista, o que ficou selecionado nelas não conta", async ({
    app,
  }) => {
    await app.launch({ documents: [doc("livro.pdf", buildPdf({ pages: pages(5) }))] });
    await app.workspace.locator('.thumb[data-page="3"]').click({ modifiers: ["ControlOrMeta"] });
    await app.page.keyboard.press("F4");
    await app.page.keyboard.press("Control+Shift+E");
    await expect(dialog(app).getByRole("radio", { name: "Página atual" })).toBeChecked();
    await expect(dialog(app).getByRole("radio", { name: "selecionada" })).toHaveCount(0);
  });

  test("um intervalo com os números do documento vira um arquivo só com aquelas páginas", async ({
    app,
  }) => {
    const box = await openDialog(app, "livro.pdf", { pages: pages(5), pageLabels: OWN_NUMBERS });
    await box.getByRole("textbox", { name: "Intervalo de páginas" }).fill("ii-1, 3");
    await expect(box.getByRole("radio", { name: "Intervalo" })).toBeChecked();
    await expect(box.locator(".form-summary")).toHaveText(
      "O arquivo novo terá 3 páginas: da 2ª à 3ª e a 5ª do original.",
    );
    await expect(box).toContainText("Os números que o documento dá às páginas recomeçam");
    await box.getByRole("button", { name: "Extrair" }).click();
    const { headers, pdf } = await savedFile(app);
    expect(headers).toEqual({ origins: "document:1", pages: "ii-1, 3" });
    expect(await firstLines(pdf)).toEqual(["página 2", "página 3", "página 5"]);
    await expect(app.page.locator("dialog")).toHaveCount(0);
    const toast = app.page.locator(".toast", { hasText: "3 páginas salvas em" });
    await expect(toast).toBeVisible();
    await toast.getByRole("button", { name: "Abrir" }).click();
    await expect.poll(() => app.calls("open_new_file")).toMatchObject([{ args: { fileId: 90 } }]);
  });

  test("sem escolher nada, sai a página à vista", async ({ app }) => {
    await app.launch({ documents: [doc("contrato.pdf", textPdf("Contrato", 4))] });
    await app.page.locator(".page-input").fill("3");
    await app.page.keyboard.press("Enter");
    await app.page.getByRole("button", { name: "Mais opções" }).click();
    await app.page.getByRole("menuitem", { name: "Extrair páginas" }).click();
    const box = dialog(app);
    await expect(box.getByRole("radio", { name: "Página atual (3)" })).toBeChecked();
    await expect(box.getByRole("radio", { name: "Página atual (3)" })).toBeFocused();
    await expect(box.locator(".form-notice"), "nada a avisar, nenhuma caixa").toBeHidden();
    await app.page.keyboard.press("Enter");
    const { headers, pdf } = await savedFile(app);
    expect(headers).toEqual({ origins: "document:1", pages: "3" });
    expect(await firstLines(pdf)).toEqual(["Contrato, página 3"]);
  });

  test("o que se preencheu e não se salvou vai para o arquivo novo", async ({ app }) => {
    const page = { fields: [{ kind: "text", name: "nome", rect: FIELD }] } as const;
    await app.launch({
      documents: [
        doc("ficha.pdf", buildPdf({ pages: [{ fields: [...page.fields] }, { lines: ["dois"] }] })),
      ],
    });
    await app.workspace.locator(".textWidgetAnnotation input").fill("Maria");
    await app.page.keyboard.press("Control+Shift+E");
    await expect(dialog(app)).toContainText("O que você preencheu ou anotou nele vai junto");
    await dialog(app).getByRole("button", { name: "Extrair" }).click();
    const { pdf } = await savedFile(app);
    const fields = await pdf.getFieldObjects();
    expect(JSON.stringify([...(fields as Map<string, unknown>).values()])).toContain("Maria");
    await expect(app.page, "e segue por salvar").toHaveTitle(/^• /);
  });

  test("as anotações vão como estão na tela: as novas, a apagada e a que ainda se escreve", async ({
    app,
  }) => {
    const highlight = (contents: string, y: number) => ({
      subtype: "Highlight" as const,
      rect: { x: 71, y, width: 102, height: 16 },
      text: contents,
    });
    const first = {
      lines: ["Título", "Segunda linha"],
      marks: [highlight("apagar", 766), highlight("manter", 600)],
    };
    const bytes = buildPdf({ pages: [first, { lines: ["dois"] }, { lines: ["três"] }] });
    await app.launch({ documents: [doc("contrato.pdf", bytes)] });
    await pageAt(app, 1).click({ button: "right", position: await titlePoint(app) });
    await app.page.getByRole("menuitem", { name: "Apagar" }).click();
    await selectLine(app, "Segunda linha");
    await app.page.keyboard.press("Control+h");
    await app.page.keyboard.press("Control+e");
    await pickTool(app, "Texto");
    await pageAt(app, 1).click({ position: { x: 300, y: 300 } });
    await expect(editors(app, "freeText")).toHaveCount(1);
    await app.page.keyboard.type("Conferir");

    await app.page.keyboard.press("Control+Shift+E");
    await expect(dialog(app)).toContainText("O que você preencheu ou anotou nele vai junto");
    await dialog(app).getByRole("textbox", { name: "Intervalo de páginas" }).fill("1-2");
    await dialog(app).getByRole("button", { name: "Extrair" }).click();
    await expect.poll(() => app.calls("save_new_file")).toHaveLength(1);
    const found = await annotationsIn(await sentBytes(app, "save_new_file"));
    expect(found.map(({ page, subtype, contents }) => [page, subtype, contents]).sort()).toEqual([
      [1, "FreeText", "Conferir"],
      [1, "Highlight", ""],
      [1, "Highlight", "manter"],
    ]);
    await expect(unsavedMark(app, "contrato.pdf"), "e seguem por salvar").toBeVisible();
  });

  test("o documento já anotado que ninguém mudou vai como está no arquivo", async ({ app }) => {
    const mark = { subtype: "Highlight" as const, rect: FIELD, text: "do arquivo" };
    const bytes = buildPdf({ pages: [{ lines: ["um"], marks: [mark] }, { lines: ["dois"] }] });
    await app.launch({ documents: [doc("anotado.pdf", bytes)] });
    // A barra carrega as anotações do arquivo para poder mudá-las, e isso não as muda.
    await app.page.keyboard.press("Control+e");
    await expect(editors(app, "highlight")).toHaveCount(1);
    await app.page.keyboard.press("Control+Shift+E");
    await expect(dialog(app).locator(".form-hint")).toHaveText("Este documento não muda.");
    await dialog(app).getByRole("button", { name: "Extrair" }).click();
    await expect.poll(() => app.calls("save_new_file")).toHaveLength(1);
    const found = await annotationsIn(await sentBytes(app, "save_new_file"));
    expect(found.map(({ contents }) => contents)).toEqual(["do arquivo"]);
  });

  test("intervalo que não existe é explicado, com o foco de volta no campo", async ({ app }) => {
    const box = await openDialog(app, "curto.pdf", { pages: pages(3) });
    const range = box.getByRole("textbox", { name: "Intervalo de páginas" });
    await range.fill("2-9");
    await range.press("Enter");
    await expect(box.getByRole("alert")).toContainText("Digite páginas de 1 a 3");
    await expect(range).toBeFocused();
    await expect(range).toHaveAttribute("aria-invalid", "true");
    expect(await app.calls("save_new_file")).toHaveLength(0);
    await range.fill("2-3");
    await expect(box.getByRole("alert"), "ao corrigir, a queixa some").toHaveCount(0);
  });

  test("avisa o que o arquivo novo perde ou leva a mais", async ({ app }) => {
    const box = await openDialog(app, "termo.pdf", {
      pages: [
        { lines: ["um"], fields: [{ kind: "signature", name: "a", rect: FIELD }] },
        { lines: ["dois"] },
      ],
      outline: [{ title: "Dois", page: 2 }],
      attachments: ["planilha.xlsx"],
      hiddenLayer: true,
    });
    const notes = box.locator(".form-notice li");
    await expect(notes).toHaveText([
      "As assinaturas digitais não valem fora do original: elas não vão.",
      "O anexo do documento vai junto.",
      "O sumário fica só com os itens destas páginas.",
      "O que o documento esconde em camadas passa a aparecer.",
    ]);
    await box.getByRole("textbox", { name: "Intervalo de páginas" }).fill("1-2");
    await expect(notes, "com todas as páginas, o sumário vai inteiro").toHaveCount(3);
  });

  test("a senha do documento continua no arquivo novo", async ({ app }) => {
    const bytes = textPdf("Sigiloso", 3, { password: "segredo", encrypted: true });
    await app.launch({ documents: [doc("sigiloso.pdf", bytes)], waitForPage: false });
    await dialog(app).getByLabel("Senha do documento").fill("segredo");
    await app.page.keyboard.press("Enter");
    await app.waitForPage();
    await app.page.keyboard.press("Control+Shift+E");
    await expect(dialog(app)).toContainText("O arquivo novo abre com a mesma senha.");
    await dialog(app).getByRole("textbox", { name: "Intervalo de páginas" }).fill("2-3");
    await dialog(app).getByRole("button", { name: "Extrair" }).click();
    await expect(savedFile(app), "sem a senha, não abre").rejects.toThrow(/password/i);
    const { pdf } = await savedFile(app, "segredo");
    expect(await firstLines(pdf)).toEqual(["Sigiloso, página 2", "Sigiloso, página 3"]);
  });

  test("o autor que não permite é respeitado, e o app diz por quê", async ({ app }) => {
    const box = await openDialog(app, "restrito.pdf", {
      pages: pages(3),
      permissions: NO_ASSEMBLY,
    });
    await expect(box.getByRole("alert")).toContainText("não permite tirar páginas dele");
    await expect(box.getByRole("radio")).toHaveCount(0);
    await expect(box.getByRole("button", { name: "Entendi" })).toBeFocused();
    await app.page.keyboard.press("Enter");
    await expect(app.page.locator("dialog")).toHaveCount(0);
  });

  test("quem desiste no seletor de arquivos volta ao que tinha escolhido", async ({ app }) => {
    await app.launch({
      documents: [doc("contrato.pdf", textPdf("Contrato", 4))],
      responses: { save_new_file: null },
    });
    await app.page.keyboard.press("Control+Shift+E");
    const range = dialog(app).getByRole("textbox", { name: "Intervalo de páginas" });
    await range.fill("2-4");
    await range.press("Enter");
    await expect.poll(() => app.calls("save_new_file")).toHaveLength(1);
    await expect(range).toHaveValue("2-4");
    await expect(range).toBeFocused();
    await expect(app.page.locator(".toast")).toHaveCount(0);
  });

  test("a falha de gravar é dita no diálogo, e dá para tentar de novo", async ({ app }) => {
    await app.launch({
      documents: [doc("contrato.pdf", textPdf("Contrato", 4))],
      failures: { save_new_file: "overwrites_source" },
    });
    await app.page.keyboard.press("Control+Shift+E");
    await dialog(app).getByRole("button", { name: "Extrair" }).click();
    await expect(dialog(app).getByRole("alert")).not.toBeEmpty();
    await expect(dialog(app).getByRole("button", { name: "Extrair" })).toBeEnabled();
  });

  test("fechar durante a montagem a interrompe, e nada é gravado", async ({ app }) => {
    await app.launch({
      documents: [doc("contrato.pdf", textPdf("Contrato", 4))],
      delays: { document_bytes: 600 },
    });
    await app.page.keyboard.press("Control+Shift+E");
    await dialog(app).getByRole("button", { name: "Extrair" }).click();
    const cancel = dialog(app).getByRole("button", { name: "Cancelar" });
    await expect(dialog(app)).toContainText("Montando o arquivo novo…");
    await expect(cancel).toBeFocused();
    await app.page.keyboard.press("Enter");
    await expect(app.page.locator("dialog")).toHaveCount(0);
    // O dobro do que a leitura ainda levaria: se fosse gravar, já teria gravado.
    await app.page.waitForTimeout(1200);
    expect(await app.calls("save_new_file")).toHaveLength(0);
    await expect(app.page.locator(".toast")).toHaveCount(0);
  });
});

test.describe("juntar PDFs", () => {
  const A = doc("a.pdf", textPdf("Alfa", 2));
  const B = doc("b.pdf", textPdf("Beta", 1));
  const C = doc("c.pdf", textPdf("Gama", 1));

  const rows = (app: ViewerApp) => dialog(app).getByRole("listitem");
  const names = (app: ViewerApp) => dialog(app).locator(".join-name");
  const join = (app: ViewerApp) => dialog(app).getByRole("button", { name: "Juntar…" });

  /** Abre o diálogo e escolhe os PDFs do cenário. */
  async function openDialog(app: ViewerApp, options: LaunchOptions): Promise<void> {
    const hasDocument = options.documents !== undefined;
    await app.launch({ waitForPage: hasDocument, ...options });
    if (!hasDocument) await expect(app.page.locator(".welcome")).toBeVisible();
    await app.page.keyboard.press("Control+Shift+J");
    await dialog(app).getByRole("button", { name: "Adicionar PDFs…" }).click();
  }

  test("o documento aberto entra primeiro, e a ordem da lista é a do arquivo", async ({ app }) => {
    await openDialog(app, { documents: [A], toJoin: [B, C] });
    await expect(names(app)).toHaveText(["a.pdf", "b.pdf", "c.pdf"]);
    await expect(dialog(app).locator(".form-summary")).toHaveText(
      "O arquivo novo terá 4 páginas, de 3 arquivos.",
    );
    await join(app).click();
    const { headers, pdf } = await savedFile(app);
    expect(headers).toEqual({ origins: "document:1,file:0,file:1" });
    expect(await firstLines(pdf)).toEqual([
      "Alfa, página 1",
      "Alfa, página 2",
      "Beta, página 1",
      "Gama, página 1",
    ]);
    await expect(app.page.locator(".toast", { hasText: "3 PDFs reunidos em" })).toBeVisible();
  });

  test("sem documento aberto, junta-se pelo menu do app", async ({ app }) => {
    await app.launch({ toJoin: [B, C], waitForPage: false });
    await app.page.getByRole("button", { name: "Configurações e ajuda" }).click();
    await app.page.getByRole("menuitem", { name: "Juntar PDFs" }).click();
    await expect(dialog(app)).toContainText("Adicione os PDFs que vão formar o arquivo novo.");
    await expect(join(app)).toBeDisabled();
    await dialog(app).getByRole("button", { name: "Adicionar PDFs…" }).press("Enter");
    await expect(join(app)).toBeEnabled();
    await join(app).click();
    const { headers } = await savedFile(app);
    expect(headers).toEqual({ origins: "file:0,file:1" });
  });

  test("a ordem muda pelo teclado, com o foco acompanhando a linha", async ({ app }) => {
    await openDialog(app, { toJoin: [A, B, C] });
    const up = dialog(app).getByRole("button", { name: "Mover c.pdf para cima" });
    await up.press("Enter");
    await expect(names(app)).toHaveText(["a.pdf", "c.pdf", "b.pdf"]);
    await expect(up).toBeFocused();
    await expect(
      dialog(app).getByRole("status").filter({ hasText: "c.pdf: 2º de 3." }),
    ).toHaveCount(1);
    await app.page.keyboard.press("Enter");
    await expect(names(app)).toHaveText(["c.pdf", "a.pdf", "b.pdf"]);
    await expect(up).toBeDisabled();
    const down = dialog(app).getByRole("button", { name: "Mover c.pdf para baixo" });
    await expect(down, "na ponta, o foco passa ao botão que ainda serve").toBeFocused();
    await expect(join(app)).toBeEnabled();
    await join(app).click();
    const { headers, pdf } = await savedFile(app);
    expect(headers).toEqual({ origins: "file:2,file:0,file:1" });
    expect((await firstLines(pdf))[0]).toBe("Gama, página 1");
  });

  test("a ordem muda arrastando pela alça, e o Esc desfaz só o arrasto", async ({ app }) => {
    await openDialog(app, { toJoin: [A, B, C] });
    await expect(names(app)).toHaveCount(3);
    const center = async (index: number): Promise<{ x: number; y: number }> => {
      const box = await dialog(app).locator(".join-grip").nth(index).boundingBox();
      if (!box) throw new Error("a alça não está na tela");
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    const { mouse } = app.page;
    const [first, last] = [await center(0), await center(2)];
    await mouse.move(first.x, first.y);
    await mouse.down();
    await mouse.move(last.x, last.y + 8, { steps: 6 });
    await expect(names(app)).toHaveText(["b.pdf", "c.pdf", "a.pdf"]);
    await expect(rows(app).nth(2)).toHaveClass(/dragging/);
    await app.page.keyboard.press("Escape");
    await expect(names(app)).toHaveText(["a.pdf", "b.pdf", "c.pdf"]);
    await expect(dialog(app), "o diálogo continua").toBeVisible();
    await mouse.up();

    await mouse.move(first.x, first.y);
    await mouse.down();
    await mouse.move(last.x, last.y + 8, { steps: 6 });
    await mouse.up();
    await expect(names(app)).toHaveText(["b.pdf", "c.pdf", "a.pdf"]);
    await expect(rows(app).nth(2)).not.toHaveClass(/dragging/);
    await expect(rows(app).nth(2)).toBeFocused();
    await expect(
      dialog(app).getByRole("status").filter({ hasText: "a.pdf: 3º de 3." }),
    ).toHaveCount(1);
  });

  test("tirar da lista leva o foco ao vizinho, e ao fim, ao botão de adicionar", async ({
    app,
  }) => {
    await openDialog(app, { toJoin: [A, B] });
    await dialog(app).getByRole("button", { name: "Tirar a.pdf da lista" }).press("Enter");
    const remaining = dialog(app).getByRole("button", { name: "Tirar b.pdf da lista" });
    await expect(remaining).toBeFocused();
    await expect(dialog(app).locator(".form-summary")).toHaveText("Adicione ao menos mais um PDF.");
    await expect(join(app)).toBeDisabled();
    await remaining.press("Enter");
    await expect(dialog(app).getByRole("button", { name: "Adicionar PDFs…" })).toBeFocused();
    await expect(dialog(app).locator(".join-empty")).toBeVisible();
  });

  test("o arquivo com senha a pede, e entra depois dela", async ({ app }) => {
    const locked = doc(
      "sigiloso.pdf",
      textPdf("Sigiloso", 1, { password: "segredo", encrypted: true }),
    );
    await openDialog(app, { toJoin: [A, locked] });
    const unlock = dialog(app).getByRole("button", { name: "Digitar a senha de sigiloso.pdf" });
    await expect(join(app)).toBeDisabled();
    await unlock.click();
    await dialog(app).getByLabel("Senha do documento").fill("errada");
    await app.page.keyboard.press("Enter");
    await expect(rows(app).nth(1)).toContainText("Senha incorreta");
    await expect(rows(app).nth(1), "o foco fica no item").toBeFocused();
    await unlock.click();
    await expect(dialog(app).getByLabel("Senha do documento")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await dialog(app).getByRole("button", { name: "Cancelar", exact: true }).click();
    await expect(rows(app), "desistir da senha não tira nada da lista").toHaveCount(2);
    await unlock.click();
    await dialog(app).getByLabel("Senha do documento").fill("segredo");
    await app.page.keyboard.press("Enter");
    await expect(rows(app).nth(1)).toContainText("1 página");
    await expect(dialog(app)).toContainText("não pede senha nem leva as restrições dos originais");
    await join(app).click();
    const { pdf } = await savedFile(app);
    expect(await firstLines(pdf)).toEqual([
      "Alfa, página 1",
      "Alfa, página 2",
      "Sigiloso, página 1",
    ]);
  });

  test("o que não pode entrar diz por quê, e segura o botão até sair da lista", async ({ app }) => {
    await openDialog(app, {
      toJoin: [
        A,
        B,
        doc("restrito.pdf", textPdf("Restrito", 1, { permissions: NO_ASSEMBLY })),
        doc("sem-impressao.pdf", textPdf("Restrito", 1, { permissions: NO_PRINTING })),
        doc("quebrado.pdf", Buffer.from("isto não é um PDF")),
      ],
    });
    await expect(rows(app).nth(2)).toContainText("O autor não permite usar as páginas");
    await expect(rows(app).nth(3)).toContainText("O autor restringe a impressão deste PDF");
    await expect(rows(app).nth(4)).toContainText("danificado ou não é um PDF válido");
    await expect(dialog(app).locator(".form-summary")).toContainText("Tire da lista");
    await expect(join(app)).toBeDisabled();
    for (const name of ["restrito.pdf", "sem-impressao.pdf", "quebrado.pdf"]) {
      await dialog(app)
        .getByRole("button", { name: `Tirar ${name} da lista` })
        .click();
    }
    await expect(join(app)).toBeEnabled();
  });

  test("a falha de ler um arquivo na hora de juntar diz de qual é", async ({ app }) => {
    await openDialog(app, { documents: [A], toJoin: [B] });
    await expect(join(app)).toBeEnabled();
    // O arquivo sai do lugar depois de lido: a leitura seguinte dele falha.
    await app.page.route("**/__chosen/*", (route) => route.fulfill({ status: 404 }));
    await join(app).click();
    await expect(dialog(app).getByRole("alert")).toContainText("b.pdf: ");
    await expect(names(app), "a lista continua como estava").toHaveText(["a.pdf", "b.pdf"]);
    await expect(join(app)).toBeEnabled();
  });

  test("a lista longa cabe na janela mínima, nos dois temas", async ({ app }) => {
    const many = Array.from({ length: 9 }, (_, index) =>
      doc(
        `relatório de gestão fiscal do quadrimestre, com o parecer do controle interno, versão ${index + 1}.pdf`,
        B.bytes,
      ),
    );
    await app.page.setViewportSize({ width: 720, height: 480 });
    await openDialog(app, { toJoin: many, settings: { appearance: { theme: "light" } } });
    await expect(rows(app)).toHaveCount(many.length);
    const fits = await dialog(app).evaluate((node) => {
      const { left, right, top, bottom } = node.getBoundingClientRect();
      const inside = left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight;
      const outside = [...node.querySelectorAll(".modal-body *")].filter((part) => {
        const box = part.getBoundingClientRect();
        return box.width > 0 && (box.left < left || box.right > right);
      });
      return { inside, outside: outside.length };
    });
    expect(fits).toEqual({ inside: true, outside: 0 });
  });
});
