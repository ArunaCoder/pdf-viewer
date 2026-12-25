import type { Attachment, AttachmentListing } from "../src/ipc";
import { attachment, expect, type LaunchOptions, listing, test, type ViewerApp } from "./app";
import { textPdf } from "./pdf";

declare global {
  interface Window {
    /** Só existe nos testes: quantas imagens a prévia pôs na memória. */
    imagesHeld: number;
  }
}

/** Abre um documento com a lista dada e o painel de anexos à vista. */
async function openPanel(
  app: ViewerApp,
  fields: Partial<AttachmentListing>,
  options: LaunchOptions = {},
) {
  const pdf = { name: "contrato.pdf", bytes: textPdf("Contrato", 1), listing: listing(fields) };
  await app.launch({ documents: [pdf], ...options });
  await app.page.getByRole("button", { name: /^Anexos/ }).click();
  const panel = app.workspace.getByRole("complementary", { name: "Anexos" });
  await expect(panel).toBeInViewport();
  return panel;
}

/** Abre a prévia do único anexo da lista e devolve o diálogo. */
async function openPreview(app: ViewerApp, item: Attachment, options: LaunchOptions = {}) {
  const panel = await openPanel(app, { attachments: [item] }, options);
  await panel.locator(".attachment-name").click();
  const preview = app.page.getByRole("dialog", { name: item.name });
  await expect(preview).toBeVisible();
  return preview;
}

const openedArgs = async (app: ViewerApp) =>
  (await app.calls("open_attachment_externally")).map(({ args }) => args);

test("o tipo que pede cuidado só abre depois da confirmação, com o nome e o tipo à vista", async ({
  app,
}) => {
  const item = attachment({
    name: "fotos.zip",
    kind: "other",
    open: { verdict: "confirm", risk: "archive" },
  });
  const preview = await openPreview(app, item);
  const openOutside = preview.getByRole("button", { name: "Abrir com o aplicativo padrão" });
  const question = app.page.getByRole("alertdialog", { name: "Abrir este anexo?" });

  await openOutside.click();
  await expect(question).toContainText("fotos.zip");
  await expect(question).toContainText("Arquivo compactado (ZIP)");
  await expect(question.getByRole("button", { name: "Cancelar" })).toBeFocused();
  await app.page.keyboard.press("Enter");
  await expect(question).toBeHidden();
  await expect(openOutside, "o foco volta a quem perguntou").toBeFocused();
  await openOutside.click();
  await app.page.keyboard.press("Escape");
  await expect(question).toBeHidden();
  expect(await openedArgs(app), "cancelar não chega a pedir nada ao Rust").toEqual([]);

  await openOutside.click();
  await question.getByRole("button", { name: "Abrir mesmo assim" }).click();
  await expect
    .poll(() => openedArgs(app))
    .toEqual([{ documentId: 1, attachmentId: 1, confirmed: true }]);
});

test("o tipo comum abre direto, sem dizer que houve confirmação", async ({ app }) => {
  const preview = await openPreview(app, attachment(), {
    responses: { open_attachment_externally: { status: "damaged" } },
  });
  await preview.getByRole("button", { name: "Abrir com o aplicativo padrão" }).click();
  await expect
    .poll(() => openedArgs(app))
    .toEqual([{ documentId: 1, attachmentId: 1, confirmed: false }]);
  await expect(app.page.locator(".toast-warning")).toContainText("danificado dentro do PDF");
});

test("o que executa código não abre, e a prévia diz por quê", async ({ app }) => {
  const item = attachment({ name: "jogo.exe", kind: "other", open: { verdict: "blocked" } });
  const preview = await openPreview(app, item);
  await expect(
    preview.getByRole("button", { name: "Abrir com o aplicativo padrão" }),
  ).toBeDisabled();
  await expect(preview.locator(".preview-details")).toContainText("o Violeta não o abre");
});

test("conferir com o que o PDF declara não vira selo de seguro", async ({ app }) => {
  const preview = await openPreview(app, attachment(), {
    responses: { verify_attachment: { status: "checksum_matches" } },
  });
  const verdict = preview.locator(".integrity");
  await expect(verdict).toContainText("nem se ele é seguro");
  await expect(verdict).toHaveClass("integrity neutral");
});

test("na janela baixa e estreita, o conteúdo da prévia tem mais lugar que os detalhes", async ({
  app,
}) => {
  await app.page.setViewportSize({ width: 720, height: 480 });
  const preview = await openPreview(
    app,
    attachment({ mimeType: "text/xml", declaredSize: 7, relationship: "Data" }),
  );
  await expect(preview.locator(".preview-text")).toBeVisible();
  const [content, facts] = await preview.evaluate((dialog) =>
    [".preview-stage", ".preview-details"].map(
      (part) => dialog.querySelector(part)?.getBoundingClientRect().height ?? 0,
    ),
  );
  expect(content).toBeGreaterThan(facts ?? Number.POSITIVE_INFINITY);
  await expect(preview.getByText("Dados do documento")).toBeHidden();
  await preview.getByText("Detalhes").click();
  await expect(preview.getByText("Dados do documento")).toBeVisible();
});

test("a lista que não se leu nunca aparece como 'nenhum anexo'", async ({ app }) => {
  const panel = await openPanel(app, { incomplete: true });
  await expect(panel).toContainText("Não foi possível ler os anexos");
  await expect(panel).not.toContainText("Nenhum anexo");
});

test("o que deu para ler aparece junto do que falta", async ({ app }) => {
  const panel = await openPanel(app, {
    attachments: [attachment()],
    unreadable: [
      { name: "perdido.pdf", origin: { kind: "document" }, reason: "missing_stream" },
      { name: "externo.txt", origin: { kind: "document" }, reason: "not_embedded" },
    ],
    incomplete: true,
  });
  await expect(panel.locator(".attachment-note")).toContainText("pode estar incompleta");
  await expect(panel.locator(".attachment")).toHaveCount(1);
  const lost = panel.locator("section", { hasText: "1 anexo perdido" });
  await expect(lost).toContainText("perdido.pdf");
  await expect(lost).not.toContainText("externo.txt");
});

test("sem anexos, e lido inteiro, o painel diz que não há nenhum", async ({ app }) => {
  await expect(await openPanel(app, {})).toContainText("Nenhum anexo");
});

for (const width of [1360, 720]) {
  test(`o nome comprido encolhe no meio, e a extensão fica à vista em ${width} px`, async ({
    app,
  }) => {
    await app.page.setViewportSize({ width, height: 700 });
    const name = `${"relatorio ".repeat(16)}final.pdf.exe`;
    const panel = await openPanel(app, {
      attachments: [attachment({ name, kind: "other", open: { verdict: "blocked" } })],
    });
    const box = await panel.locator(".attachment").boundingBox();
    const tail = panel.locator(".name-tail");
    await expect(tail).toHaveText(".pdf.exe");
    const end = await tail.boundingBox();
    expect(end && box && end.x + end.width <= box.x + box.width, "cabe no cartão").toBe(true);
    await expect(panel.locator(".attachment-name")).toHaveText(name);
  });
}

test("ao salvar todos, o que executa código só vai junto se a pessoa quiser", async ({ app }) => {
  const batch = {
    folder: "D:\\notas",
    place: 8,
    saved: 1,
    skipped: 1,
    suspect: [],
    unmarked: 0,
    failed: [],
  };
  const panel = await openPanel(
    app,
    {
      attachments: [
        attachment(),
        attachment({ id: 2, name: "jogo.exe", kind: "other", open: { verdict: "blocked" } }),
      ],
    },
    { responses: { save_attachments: batch } },
  );
  const question = app.page.getByRole("alertdialog");
  const saveAll = panel.getByRole("button", { name: "Salvar todos" });
  await saveAll.click();
  await expect(question).toContainText("jogo.exe");
  await app.page.keyboard.press("Escape");
  await expect(question).toBeHidden();
  expect(await app.calls("save_attachments")).toEqual([]);

  await saveAll.click();
  await expect(question.getByRole("button", { name: "Salvar só o outro" })).toBeFocused();
  await app.page.keyboard.press("Enter");
  await expect(app.page.locator(".toast-success")).toContainText(
    "1 arquivo que pode executar código ficou de fora",
  );
  await saveAll.click();
  await question.getByRole("button", { name: "Salvar todos" }).click();
  await expect
    .poll(async () => (await app.calls("save_attachments")).map(({ args }) => args))
    .toEqual([
      { documentId: 1, attachmentIds: null, includeBlocked: false },
      { documentId: 1, attachmentIds: null, includeBlocked: true },
    ]);
});

test("o anexo salvo danificado é avisado", async ({ app }) => {
  const saved = { path: "D:\\nota.xml", place: 9, marked: true, integrity: { status: "damaged" } };
  const panel = await openPanel(
    app,
    { attachments: [attachment()] },
    { responses: { save_attachment: saved } },
  );
  await panel.getByRole("button", { name: /^Salvar como/ }).click();
  const warning = app.page.locator(".toast-warning");
  await expect(warning).toContainText("Anexo salvo em D:\\nota.xml");
  await expect(warning).toContainText("danificado");
  await warning.getByRole("button", { name: "Mostrar na pasta" }).click();
  await expect.poll(() => app.calls("show_saved")).toMatchObject([{ args: { place: 9 } }]);
});

test("a imagem usa o tipo que o núcleo reconheceu", async ({ app }) => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>';
  const item = attachment({
    name: "desenho.svg",
    mimeType: null,
    kind: "image",
    imageType: "image/svg+xml",
    open: { verdict: "confirm", risk: "web_page" },
  });
  const panel = await openPanel(app, { attachments: [item] });
  await app.page.evaluate((content) => {
    const { __TAURI_INTERNALS__: internals } = window as unknown as {
      __TAURI_INTERNALS__: { invoke: (command: string, args?: unknown) => Promise<unknown> };
    };
    const { invoke } = internals;
    internals.invoke = (command, args) =>
      command === "attachment_bytes"
        ? Promise.resolve(new TextEncoder().encode(content).buffer)
        : invoke(command, args);
  }, svg);
  await panel.locator(".attachment-name").click();
  const image = app.page.locator(".preview-image");
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(9);
});

test("fechar a prévia antes de a imagem chegar não a deixa na memória", async ({ app }) => {
  await app.page.addInitScript(() => {
    const create = URL.createObjectURL.bind(URL);
    window.imagesHeld = 0;
    URL.createObjectURL = (source) => {
      if (source instanceof Blob && source.type === "image/png") window.imagesHeld += 1;
      return create(source);
    };
  });
  const item = attachment({ name: "foto.png", kind: "image", imageType: "image/png" });
  const preview = await openPreview(app, item, { delays: { attachment_bytes: 400 } });
  await app.page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
  await app.page.waitForTimeout(600);
  expect(await app.page.evaluate(() => window.imagesHeld)).toBe(0);
  expect(await app.calls("verify_attachment"), "nem é conferida à toa").toEqual([]);
});
