import type { Page } from "@playwright/test";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

import type { Signature } from "../src/ipc";
import { expect, type FakeDocument, goodCheck, test, type ViewerApp } from "./app";
import { buildPdf } from "./pdf";

const PASSWORD = "segredo";

function form(name: string, extra: Partial<FakeDocument> = {}, password?: string): FakeDocument {
  const bytes = buildPdf({
    ...(password === undefined ? {} : { password, encrypted: true }),
    pages: [
      {
        lines: ["Requerimento"],
        fields: [
          { kind: "text", name: "nome", rect: { x: 60, y: 600, width: 300, height: 24 } },
          {
            kind: "choice",
            name: "estado",
            options: ["PE", "MG", "SP"],
            value: "PE",
            rect: { x: 60, y: 550, width: 100, height: 24 },
          },
        ],
      },
    ],
  });
  return { name, bytes, ...extra };
}

/** Um documento de uma página com um campo de texto e um link para `url`. */
function linkedForm(name: string, url: string): FakeDocument {
  const at = (y: number) => ({ x: 60, y, width: 300, height: 24 });
  const page = {
    fields: [{ kind: "text" as const, name: "nome", rect: at(600) }],
    links: [{ rect: at(500), url }],
  };
  return { name, bytes: buildPdf({ pages: [page] }) };
}

const field = (app: ViewerApp, name: string) => app.workspace.locator(`[name="${name}"]`);
const question = (page: Page, name: string) => page.getByRole("dialog", { name });
const unsaved = (page: Page) => question(page, "Salvar as alterações?");

/** O que o webview mandou gravar na última chamada do comando. */
async function sentBytes(app: ViewerApp, command: string): Promise<Buffer> {
  const last = (await app.calls(command)).at(-1);
  return Buffer.from(last?.body ?? "", "base64");
}

/** Os valores do formulário, relidos do arquivo por outro leitor que não o app. */
async function formValues(bytes: Buffer, password?: string): Promise<Record<string, unknown>> {
  const task = getDocument({
    data: new Uint8Array(bytes),
    ...(password === undefined ? {} : { password }),
  });
  const fields = await (await task.promise).getFieldObjects();
  await task.destroy();
  return Object.fromEntries(
    [...(fields ?? [])].map(([name, [first]]) => [
      name,
      (first as { value?: unknown } | undefined)?.value,
    ]),
  );
}

test("o formulário preenchido é salvo no arquivo original, e o valor volta ao reabrir", async ({
  app,
  context,
}) => {
  const document = form("requerimento.pdf");
  await app.launch({ documents: [document] });
  const tab = app.tab("requerimento.pdf");
  await expect(tab.getByRole("img", { name: "Alterações não salvas" })).toHaveCount(0);

  await field(app, "nome").fill("João Conceição");
  await field(app, "estado").selectOption("MG");
  await expect(tab.getByRole("img", { name: "Alterações não salvas" })).toBeVisible();
  await expect(tab).toHaveAccessibleName("requerimento.pdf, alterações não salvas");
  await expect(app.page).toHaveTitle("• requerimento.pdf · Violeta PDF");

  await app.page.keyboard.press("Control+s");
  await expect(app.page.getByText("Alterações salvas em requerimento.pdf.")).toBeVisible();
  await expect(tab.getByRole("img", { name: "Alterações não salvas" })).toHaveCount(0);
  await expect(app.page).toHaveTitle("requerimento.pdf · Violeta PDF");

  const [call] = await app.calls("save_document");
  expect(call?.headers).toEqual({ "document-id": "1" });
  const saved = await sentBytes(app, "save_document");
  expect(saved.subarray(0, document.bytes.length).equals(document.bytes)).toBe(true);
  expect(await formValues(saved)).toEqual({ nome: "João Conceição", estado: "MG" });

  const reopened = new (app.constructor as typeof ViewerApp)(await context.newPage());
  await reopened.launch({ documents: [{ name: "requerimento.pdf", bytes: saved }] });
  await expect(field(reopened, "nome")).toHaveValue("João Conceição");
  await expect(field(reopened, "estado")).toHaveValue("MG");
});

test("a segunda gravação leva também o que a primeira já tinha", async ({ app }) => {
  await app.launch({ documents: [form("requerimento.pdf")] });
  await field(app, "nome").fill("Ana");
  await app.page.keyboard.press("Control+s");
  await expect.poll(async () => (await app.calls("save_document")).length).toBe(1);
  await expect(app.page).toHaveTitle("requerimento.pdf · Violeta PDF");

  await field(app, "estado").selectOption("SP");
  await expect(app.page).toHaveTitle("• requerimento.pdf · Violeta PDF");
  await app.page.keyboard.press("Control+s");
  await expect.poll(async () => (await app.calls("save_document")).length).toBe(2);
  expect(await formValues(await sentBytes(app, "save_document"))).toEqual({
    nome: "Ana",
    estado: "SP",
  });
});

test("salvar cópia leva o preenchimento; sem nada preenchido, copia o arquivo como está", async ({
  app,
}) => {
  await app.launch({ documents: [form("requerimento.pdf")] });
  await app.page.keyboard.press("Control+s");
  await expect(app.page.getByText("Cópia salva em C:\\Documentos\\copia.pdf")).toBeVisible();
  expect(await app.calls("save_document_copy")).toHaveLength(1);

  await field(app, "nome").fill("Ana");
  await app.page.keyboard.press("Control+Shift+S");
  await expect.poll(async () => (await app.calls("save_edited_copy")).length).toBe(1);
  expect((await formValues(await sentBytes(app, "save_edited_copy"))).nome).toBe("Ana");
  expect(await app.calls("save_document")).toEqual([]);
  await expect(app.page).toHaveTitle("requerimento.pdf · Violeta PDF");

  // A cópia não leva as alterações ao original: o Ctrl+S ainda tem o que gravar nele.
  await app.page.keyboard.press("Control+s");
  await expect.poll(async () => (await app.calls("save_document")).length).toBe(1);
});

test("o menu traz Salvar só quando há o que gravar no original", async ({ app }) => {
  await app.launch({ documents: [form("requerimento.pdf")] });
  const more = app.page.getByRole("button", { name: "Mais opções" });
  await more.click();
  await expect(app.page.getByRole("menuitem", { name: /^Salvar\s*Ctrl\+S/ })).toBeDisabled();
  await expect(app.page.getByRole("menuitem", { name: /^Salvar cópia…/ })).toBeEnabled();
  await app.page.keyboard.press("Escape");

  await field(app, "nome").fill("Ana");
  await more.click();
  await app.page.getByRole("menuitem", { name: /^Salvar\s*Ctrl\+S/ }).click();
  await expect.poll(async () => (await app.calls("save_document")).length).toBe(1);
});

test("o botão Salvar aparece com a alteração, some depois de salvar e devolve o foco", async ({
  app,
}) => {
  await app.launch({ documents: [form("requerimento.pdf")], delays: { save_document: 400 } });
  const save = app.page.locator(".toolbar").getByRole("button", { name: "Salvar", exact: true });
  await expect(save).toBeHidden();
  await field(app, "nome").fill("Ana");
  await expect(save).toBeVisible();
  await expect(save).toHaveAttribute("title", "Salvar (Ctrl+S)");

  await save.press("Enter");
  await expect(save).toHaveAttribute("aria-busy", "true");
  await expect(save).toBeHidden();
  await expect(app.workspace.locator(".viewer-container")).toBeFocused();
  expect(await app.calls("save_document")).toHaveLength(1);
});

test("o botão Salvar cabe na barra em toda largura, ou fica só no menu", async ({ app }) => {
  await app.launch({ documents: [form("requerimento.pdf")] });
  await field(app, "nome").fill("Ana");
  for (const width of [720, 860, 1024, 1280, 1600]) {
    await app.page.setViewportSize({ width, height: 600 });
    await expect
      .poll(
        () =>
          app.page.evaluate(() => {
            const buttons = [...document.querySelectorAll<HTMLElement>(".toolbar button")];
            const edges = buttons
              .filter((node) => node.checkVisibility())
              .map((node) => node.getBoundingClientRect().right);
            return Math.max(...edges) <= window.innerWidth;
          }),
        `a barra passa da janela em ${width} px`,
      )
      .toBe(true);
  }
  await app.page.setViewportSize({ width: 720, height: 600 });
  await app.page.getByRole("button", { name: "Mais opções" }).click();
  await expect(app.page.getByRole("menuitem", { name: /^Salvar\s*Ctrl\+S/ })).toBeEnabled();
});

test("documento com senha é salvo com a mesma senha", async ({ app }) => {
  const document = form("sigiloso.pdf", {}, PASSWORD);
  await app.launch({ documents: [document], waitForPage: false });
  await app.page.getByLabel("Senha do documento").fill(PASSWORD);
  await app.page.keyboard.press("Enter");
  await app.waitForPage();
  await field(app, "nome").fill("João Conceição");
  await app.page.keyboard.press("Control+s");
  await expect.poll(async () => (await app.calls("save_document")).length).toBe(1);

  const saved = await sentBytes(app, "save_document");
  expect(saved.includes("João"), "o valor não vai em claro").toBe(false);
  await expect(formValues(saved)).rejects.toThrow(/password/i);
  expect((await formValues(saved, PASSWORD)).nome).toBe("João Conceição");
});

test("o que veio de um anexo não tem original: as alterações vão para uma cópia", async ({
  app,
}) => {
  await app.launch({ documents: [form("anexo.pdf", { fromAttachment: true })] });
  await field(app, "nome").fill("Ana");
  await app.page.keyboard.press("Control+w");
  await unsaved(app.page).getByRole("button", { name: "Salvar cópia…" }).click();
  await expect(app.tab("anexo.pdf")).toHaveCount(0);
  expect((await formValues(await sentBytes(app, "save_edited_copy"))).nome).toBe("Ana");
  expect(await app.calls("save_document")).toEqual([]);
});

test("salvar sobre um documento assinado pede confirmação uma vez, e o aviso se atualiza", async ({
  app,
}) => {
  const signature: Signature = {
    kind: "signature",
    signer: "Ana Lima",
    signedAt: null,
    reason: null,
    location: null,
    coverage: "whole_document",
  };
  await app.launch({
    documents: [form("termo.pdf", { signatures: [signature], checks: [goodCheck()] })],
  });
  const warning = question(app.page, "Este documento é assinado");
  const notice = app.workspace.getByRole("region", { name: "Assinaturas do documento" });
  await notice.getByRole("button", { name: "Conferir assinaturas" }).click();
  await expect(notice).toContainText("Assinatura conferida");
  await app.page.keyboard.press("Escape");

  await field(app, "nome").fill("Ana");
  await app.page.keyboard.press("Control+s");
  await expect(warning).toContainText("alterado depois de assinado");
  await warning.getByRole("button", { name: "Cancelar" }).click();
  expect(await app.calls("save_document")).toEqual([]);
  await expect(app.page).toHaveTitle("• termo.pdf · Violeta PDF");

  await app.page.keyboard.press("Control+s");
  await warning.getByRole("button", { name: "Salvar no original" }).click();
  await expect.poll(async () => (await app.calls("save_document")).length).toBe(1);
  await expect
    .poll(async () => (await app.calls("list_signatures")).length, {
      message: "a cobertura muda com a gravação, e a lista é relida",
    })
    .toBe(2);
  // O que se conferiu era do arquivo de antes.
  await expect(notice).toContainText("A validade ainda não foi conferida.");
  await notice.getByRole("button", { name: "Conferir assinaturas" }).click();
  await expect(notice).toContainText("Assinatura conferida");
  expect(await app.calls("verify_signatures"), "confere-se o arquivo novo").toHaveLength(2);
  await app.page.keyboard.press("Escape");

  await field(app, "nome").fill("Ana Lima");
  await app.page.keyboard.press("Control+s");
  await expect.poll(async () => (await app.calls("save_document")).length).toBe(2);
});

for (const [code, reason] of [
  ["file_changed", "O arquivo foi alterado por outro programa depois de aberto aqui."],
  ["read_only_file", "O arquivo é somente leitura."],
  ["access_denied", "O Windows não deu permissão para usar este arquivo ou pasta."],
  ["file_in_use", "O arquivo está em uso por outro programa."],
  ["disk_full", "Não há espaço livre no disco."],
  ["read_only_location", "Este disco ou pasta não aceita gravação."],
  ["location_unavailable", "A unidade ou a rede onde o arquivo está não responde."],
] as const) {
  test(`quando o original não pode ser gravado (${code}), a saída é uma cópia`, async ({ app }) => {
    await app.launch({
      documents: [form("requerimento.pdf")],
      failures: { save_document: code },
    });
    await field(app, "nome").fill("Ana");
    await app.page.keyboard.press("Control+s");
    const failed = question(app.page, "Não foi possível salvar no original");
    await expect(failed.getByText(reason)).toBeVisible();
    await failed.getByRole("button", { name: "Cancelar" }).click();
    await expect(app.page).toHaveTitle("• requerimento.pdf · Violeta PDF");

    await app.page.keyboard.press("Control+s");
    await failed.getByRole("button", { name: "Salvar cópia…" }).click();
    await expect(app.page).toHaveTitle("requerimento.pdf · Violeta PDF");
    expect((await formValues(await sentBytes(app, "save_edited_copy"))).nome).toBe("Ana");
  });
}

test("fechar a aba sem alteração não pergunta; com alteração, pergunta e obedece", async ({
  app,
}) => {
  await app.launch({
    documents: [form("intacto.pdf"), form("alterado.pdf")],
  });
  await app
    .tab("intacto.pdf")
    .getByRole("button", { name: /Fechar/ })
    .click();
  await expect(app.tab("intacto.pdf")).toHaveCount(0);

  await field(app, "nome").fill("Ana");
  await app.page.keyboard.press("Control+w");
  const save = unsaved(app.page).getByRole("button", { name: "Salvar", exact: true });
  await expect(save).toBeFocused();
  await unsaved(app.page).getByRole("button", { name: "Cancelar" }).click();
  await expect(field(app, "nome")).toHaveValue("Ana");

  await app.page.keyboard.press("Control+w");
  await app.page.keyboard.press("Escape");
  await expect(unsaved(app.page)).toHaveCount(0);
  await expect(app.tab("alterado.pdf")).toHaveCount(1);

  await app.page.keyboard.press("Control+w");
  await unsaved(app.page).getByRole("button", { name: "Não salvar" }).click();
  await expect(app.tab("alterado.pdf")).toHaveCount(0);
  expect(await app.calls("save_document")).toEqual([]);
});

test("salvar ao fechar grava e fecha; se a gravação não acontece, a aba fica", async ({ app }) => {
  await app.launch({
    documents: [form("anexo.pdf", { fromAttachment: true }), form("requerimento.pdf")],
    // A pessoa desiste no seletor de arquivo da cópia.
    responses: { save_edited_copy: null },
  });
  await field(app, "nome").fill("Ana");
  await app.page.keyboard.press("Control+w");
  await unsaved(app.page).getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(app.tab("requerimento.pdf")).toHaveCount(0);
  expect((await formValues(await sentBytes(app, "save_document"))).nome).toBe("Ana");

  await app.tab("anexo.pdf").click();
  await field(app, "nome").fill("Bruno");
  await app.page.keyboard.press("Control+w");
  await unsaved(app.page).getByRole("button", { name: "Salvar cópia…" }).click();
  await expect.poll(async () => (await app.calls("save_edited_copy")).length).toBe(1);
  await expect(field(app, "nome")).toHaveValue("Bruno");
});

test("o que se digita enquanto o fechamento salva vai para o arquivo antes de a aba fechar", async ({
  app,
}) => {
  await app.launch({ documents: [form("requerimento.pdf")], delays: { save_document: 1500 } });
  await field(app, "nome").fill("Ana");
  await app.page.keyboard.press("Control+w");
  await unsaved(app.page).getByRole("button", { name: "Salvar", exact: true }).click();
  await expect.poll(async () => (await app.calls("save_document")).length).toBe(1);
  await field(app, "nome").fill("Ana da Silva");
  await expect(app.tab("requerimento.pdf")).toHaveCount(0);
  expect((await formValues(await sentBytes(app, "save_document"))).nome).toBe("Ana da Silva");
  await expect(app.page.locator("dialog"), "sem perguntar outra vez").toHaveCount(0);
});

test("salvar de novo durante uma gravação leva o que se digitou nesse meio-tempo", async ({
  app,
}) => {
  await app.launch({ documents: [form("requerimento.pdf")], delays: { save_document: 1500 } });
  await field(app, "nome").fill("Ana");
  await app.page.keyboard.press("Control+s");
  await expect.poll(async () => (await app.calls("save_document")).length).toBe(1);
  await field(app, "nome").fill("Ana da Silva");
  await app.page.keyboard.press("Control+s");
  await expect.poll(async () => (await app.calls("save_document")).length).toBe(2);
  await expect(app.page.getByText(/salvas|foi salvo/), "a segunda ainda está indo").toHaveCount(0);
  await expect(app.page.getByText("Alterações salvas em requerimento.pdf.")).toBeVisible();
  await expect(
    app.tab("requerimento.pdf").getByRole("img", { name: "Alterações não salvas" }),
  ).toHaveCount(0);
  expect((await formValues(await sentBytes(app, "save_document"))).nome).toBe("Ana da Silva");
});

test("uma pergunta que leva a outra: o Esc desiste da última, e o foco volta ao campo", async ({
  app,
}) => {
  const signature: Signature = {
    kind: "signature",
    signer: "Ana Lima",
    signedAt: null,
    reason: null,
    location: null,
    coverage: "whole_document",
  };
  await app.launch({
    documents: [form("termo.pdf", { signatures: [signature] })],
    failures: { save_document: "file_changed" },
  });
  await field(app, "nome").fill("Ana");
  await app.page.keyboard.press("Control+w");
  await unsaved(app.page).getByRole("button", { name: "Salvar", exact: true }).click();
  const signed = question(app.page, "Este documento é assinado");
  await expect(signed).toHaveAccessibleDescription(/alterado depois de assinado/);
  await signed.getByRole("button", { name: "Salvar no original" }).click();
  await expect(question(app.page, "Não foi possível salvar no original")).toBeVisible();
  await expect(app.page.getByRole("dialog"), "uma de cada vez").toHaveCount(1);

  await app.page.keyboard.press("Escape");
  await expect(app.page.locator("dialog")).toHaveCount(0);
  await expect(field(app, "nome")).toBeFocused();
  await expect(app.tab("termo.pdf"), "sem salvar, a aba fica").toHaveCount(1);
});

test("cancelar numa das abas do lote para o fechamento ali", async ({ app }) => {
  await app.launch({
    documents: [form("um.pdf"), form("dois.pdf"), form("tres.pdf"), form("quatro.pdf")],
  });
  await app.tab("tres.pdf").click();
  await field(app, "nome").fill("Ana");
  await app.tab("um.pdf").click();
  const closeOthers = async () => {
    await app.tab("um.pdf").click({ button: "right" });
    await app.page.getByRole("menuitem", { name: "Fechar as outras" }).click();
  };

  await closeOthers();
  await expect(unsaved(app.page).getByText("tres.pdf")).toBeVisible();
  await unsaved(app.page).getByRole("button", { name: "Cancelar" }).click();
  await expect(app.page.locator("dialog")).toHaveCount(0);
  await expect(app.page.locator(".tab .tab-name")).toHaveText(["um.pdf", "tres.pdf", "quatro.pdf"]);
  await expect(app.tab("tres.pdf"), "a que ela quis manter fica à vista").toHaveClass(/active/);

  await closeOthers();
  await unsaved(app.page).getByRole("button", { name: "Não salvar" }).click();
  await expect(app.page.locator(".tab .tab-name")).toHaveText(["um.pdf"]);
  await expect(app.tab("um.pdf")).toHaveClass(/active/);
});

test("fechar a janela com uma pergunta já aberta espera por ela, sem empilhar outra", async ({
  app,
}) => {
  await app.launch({
    documents: [form("um.pdf"), form("dois.pdf")],
    failures: { save_document: "file_changed" },
  });
  await app.tab("um.pdf").click();
  await field(app, "nome").fill("Ana");
  await app.tab("dois.pdf").click();
  await field(app, "nome").fill("Bruno");
  await app.page.keyboard.press("Control+s");
  const failed = question(app.page, "Não foi possível salvar no original");
  await expect(failed).toBeVisible();

  await app.page.evaluate(() => window.emitFromRust("close-requested", null));
  await expect.poll(async () => (await app.calls("acknowledge_close")).length).toBe(1);
  await expect(app.page.locator("dialog")).toHaveCount(1);
  await failed.getByRole("button", { name: "Salvar cópia…" }).click();
  await expect(unsaved(app.page).getByText("um.pdf")).toBeVisible();
  await unsaved(app.page).getByRole("button", { name: "Não salvar" }).click();
  await expect.poll(async () => (await app.calls("close_window")).length).toBe(1);
});

test("fechar a janela pergunta por documento alterado, e cancelar deixa tudo aberto", async ({
  app,
}) => {
  await app.launch({
    documents: [form("um.pdf"), form("dois.pdf"), form("tres.pdf")],
  });
  await field(app, "nome").fill("no terceiro");
  await app.tab("um.pdf").click();
  await field(app, "nome").fill("no primeiro");
  expect(
    (await app.calls("set_unsaved")).map(({ args }) => args),
    "o Rust sabe que fechar perderia alguma coisa",
  ).toEqual([
    { documentId: 3, unsaved: true },
    { documentId: 1, unsaved: true },
  ]);

  const closeWindow = () => app.page.evaluate(() => window.emitFromRust("close-requested", null));
  await closeWindow();
  await expect(unsaved(app.page).getByText("um.pdf")).toBeVisible();
  expect(await app.calls("acknowledge_close"), "responde antes de a pessoa decidir").toHaveLength(
    1,
  );
  // Insistir no X não empilha perguntas, mas continua sendo respondido.
  await closeWindow();
  await expect.poll(async () => (await app.calls("acknowledge_close")).length).toBe(2);
  await expect(app.page.getByRole("dialog")).toHaveCount(1);

  await unsaved(app.page).getByRole("button", { name: "Não salvar" }).click();
  await expect(unsaved(app.page).getByText("tres.pdf")).toBeVisible();
  await unsaved(app.page).getByRole("button", { name: "Cancelar" }).click();
  await expect(app.page.locator(".tab")).toHaveCount(3);
  expect(await app.calls("close_window")).toEqual([]);

  // De novo, a começar pelo que ficou na tela.
  await closeWindow();
  await expect(unsaved(app.page).getByText("tres.pdf")).toBeVisible();
  await unsaved(app.page).getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(unsaved(app.page).getByText("um.pdf")).toBeVisible();
  await unsaved(app.page).getByRole("button", { name: "Não salvar" }).click();
  await expect.poll(async () => (await app.calls("close_window")).length).toBe(1);
  const [saved] = await app.calls("save_document");
  expect(saved?.headers).toEqual({ "document-id": "3" });
});

test("fechar a janela durante uma gravação diz o que falta gravar", async ({ app }) => {
  await app.launch({
    documents: [form("um.pdf")],
    responses: {
      close_window: { state: "writing", names: ["anexos na pasta Notas", "copia.pdf"] },
    },
  });
  await app.page.evaluate(() => window.emitFromRust("close-requested", null));
  const pending = question(app.page, "Ainda há arquivos sendo gravados");
  await expect(pending.getByText("anexos na pasta Notas, copia.pdf")).toBeVisible();
  await expect(pending.getByRole("button", { name: "Esperar e fechar" })).toBeFocused();
  await pending.getByRole("button", { name: "Fechar agora" }).click();
  await expect
    .poll(async () => (await app.calls("close_window")).map(({ args }) => args))
    .toEqual([{ interrupt: false }, { interrupt: true }]);
});

test("um link para o endereço do próprio app não recarrega a janela", async ({ app, baseURL }) => {
  const url = `${baseURL}/`;
  await app.launch({ documents: [linkedForm("convite.pdf", url)] });
  await field(app, "nome").fill("Ana");
  let loads = 0;
  app.page.on("load", () => {
    loads += 1;
  });
  await app.workspace.locator(".linkAnnotation a").click();
  await expect
    .poll(async () => (await app.calls("open_external_link")).map((call) => call.args))
    .toEqual([{ url, label: "" }]);
  await expect(field(app, "nome")).toHaveValue("Ana");
  expect(loads, "a janela não foi trocada").toBe(0);
});
